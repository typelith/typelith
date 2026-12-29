// Phase 2 of `lith::sab` wire generation: pure declarative TS & Safe-Rust renderer over `ResolvedLayout` IR.
// Declarative `code` template blocks: zero imperative line accumulation, zero single-line Rust struct blobs.

import { code, finishFile } from "./code.ts";
import {
  channelVersion, checkSabName, elementStride, fieldsWords, magicWord, mirrorVersion, pagesVersion,
  resolveChannel, resolveEnum, resolveMirror, resolvePages, resolveRow,
  rustFieldDecodeExpr, rustScalarType, scalarWords,
  validateChannel, validateEnum, validateMirror, validatePages, validateRow,
  type ResolvedChannel, type ResolvedChannelSection, type ResolvedEnum,
  type ResolvedField, type ResolvedMirror, type ResolvedPages, type ResolvedRow,
} from "./sab-layout.ts";
import {
  SAB_MIRROR_DATA, SAB_MIRROR_RETRIES, SAB_SLOT_CONTROL, SAB_SLOT_FREE, SAB_SLOT_READY, SAB_SLOT_WRITING,
} from "./sab-runtime.ts";
import {
  SAB_DEFINITIONS, SAB_ENUMS, SAB_RUST_MODULES,
  type SabChannelSchema, type SabDefinition, type SabEnumSchema,
  type SabMirrorSchema, type SabPagesSchema, type SabRustModuleSpec,
} from "./sab-schemas.ts";

export {
  SAB_MIRROR_DATA, SAB_MIRROR_RETRIES, SAB_SLOT_CONTROL, SAB_SLOT_FREE, SAB_SLOT_READY, SAB_SLOT_WRITING,
  channelVersion, checkSabName, elementStride, fieldsWords, magicWord, mirrorVersion, pagesVersion, scalarWords,
  validateChannel, validateEnum, validateMirror, validatePages, validateRow,
};

interface NodeFsReader { readFileSync(path: URL, encoding: "utf8"): string }

function loadSabRuntimeSource(): string {
  const host = globalThis as { readonly process?: { getBuiltinModule(id: "node:fs"): NodeFsReader } };
  const fs = host.process?.getBuiltinModule("node:fs");
  if (!fs) throw new Error("sab-codegen requires Node 22+ process.getBuiltinModule('node:fs')");
  return fs.readFileSync(new URL("./sab-runtime.ts", import.meta.url), "utf8").trimEnd();
}

const SAB_RUNTIME_SOURCE = finishFile([
  "// AUTO-GENERATED from tools/wire/sab-runtime.ts (lith::sab). DO NOT EDIT.",
  "// Regenerate: node tools/gen.mjs --only sab",
  "\n",
  loadSabRuntimeSource(),
]);

const joinBlocks = (blocks: readonly string[]): string => finishFile([blocks.filter(Boolean).join("\n\n")]);

const tsBanner = (label: string): string => code`
  // AUTO-GENERATED from tools/wire/sab-schemas.ts (${label}, lith::sab). DO NOT EDIT.
  // Regenerate: node tools/gen.mjs --only sab
`;

function renderTsRowSection(sectionClassName: string, row: ResolvedRow): string {
  return code`
    /** ${row.wordStride}-word rows, read in place (lith::sab rows section). */
    export class ${sectionClassName} {
      readonly length: number;
      ${row.hasWords && "readonly #words: Uint32Array;"}
      ${row.hasF64 && "readonly #numbers: Float64Array;"}
      ${row.hasF32 && "readonly #singles: Float32Array;"}
      constructor(buffer: ArrayBufferLike, at: number, count: number) {
        this.length = count;
        ${row.hasWords && `this.#words = new Uint32Array(buffer, at, count * ${row.wordStride});`}
        ${row.hasF64 && `this.#numbers = new Float64Array(buffer, at, count * ${row.f64Stride});`}
        ${row.hasF32 && `this.#singles = new Float32Array(buffer, at, count * ${row.wordStride});`}
      }
      ${row.fields.map((f) => `${f.tsName}(i: number): ${f.tsType} { return ${f.rowReadExpr}; }`)}
    }
  `;
}

function renderChannelImports(c: ResolvedChannel): string {
  const hasReader = c.direction === "RustToTypeScript" || c.direction === "TypeScriptToRustSlot";
  const specs = [
    ...(hasReader && c.hasPool ? ["BytePool"] : []),
    ...(hasReader && c.hasRowsWithHandles ? ["HANDLE_HIGH_MULT"] : []),
    ...(hasReader ? ["openSabPacket"] : []),
    ...(c.direction === "TypeScriptToRust" ? ["writeSabPacket"] : []),
    ...(c.direction === "TypeScriptToRustSlot" ? ["writeSabSlotPacket"] : []),
    ...(hasReader ? ["type SabSectionSpec"] : []),
    ...(c.direction === "TypeScriptToRustSlot" && c.hasPool ? ["type SabSlotPoolInput"] : []),
  ];
  return code`
    import { ${specs.join(", ")} } from ${JSON.stringify(c.runtimeImportPath)};
    ${hasReader && c.hasPool && "export { BytePool };"}
    ${!hasReader && c.hasPool && `export { BytePool } from ${JSON.stringify(c.runtimeImportPath)};`}
  `;
}

function renderChannelReader(c: ResolvedChannel): readonly string[] {
  const rowClasses = c.sections.flatMap((s) =>
    s.body.kind === "rows" ? [renderTsRowSection(s.body.sectionClassName, s.body.row)] : []);
  const sectionSpecs = c.sections.map((s) => `{ name: ${JSON.stringify(s.schemaName)}, stride: ${s.strideBytes} },`);
  const sectionAssigns = c.sections.map((s): string => {
    if (s.body.kind === "fixed") return `this.${s.tsName} = packet.${s.body.packetMethod}(${s.index});`;
    if (s.body.kind === "pool") return `this.${s.tsName} = packet.pool(${s.index});`;
    return `this.${s.tsName} = new ${s.body.sectionClassName}(buffer, packet.rowsAt(${s.index}), packet.rowsCount(${s.index}));`;
  });
  const specConst = `${c.screamingName}_SECTIONS`;
  return [
    ...rowClasses,
    code`
      const ${specConst}: readonly SabSectionSpec[] = [
        ${sectionSpecs}
      ];

      /** One validated ${c.name} packet, read in place. Throws a RangeError on a wrong magic, version or directory. */
      export class ${c.name}Reader {
        ${c.headerWords.map((h) => `readonly ${h.tsName}: number;`)}
        ${c.sections.map((s) => `readonly ${s.tsName}: ${s.tsReaderType};`)}
        constructor(buffer: ArrayBufferLike, base: number = ${c.defaultBase}) {
          const packet = openSabPacket(buffer, base, ${JSON.stringify(c.name)}, ${c.screamingName}_MAGIC, ${c.screamingName}_VERSION, ${specConst});
          ${c.headerWords.map((h) => `this.${h.tsName} = packet.headerWord(${h.index});`)}
          ${sectionAssigns}
        }
      }
    `,
  ];
}

const renderPacketSectionExpr = (s: ResolvedChannelSection): string =>
  s.body.kind === "fixed" ? `{ kind: ${JSON.stringify(s.body.element)}, data: input.${s.tsName} },`
    : `{ kind: "pool", items: input.${s.tsName} },`;

const renderSlotSectionExpr = (s: ResolvedChannelSection): string =>
  s.body.kind === "fixed" ? `{ kind: ${JSON.stringify(s.body.element)}, data: input.${s.tsName} },`
  : s.body.kind === "rows" ? `{ kind: "rows", rowWords: ${s.body.row.wordStride}, words: input.${s.tsName} },`
  : `{ kind: "pool", name: ${JSON.stringify(s.schemaName)}, pool: input.${s.tsName} },`;

function renderChannelWriter(c: ResolvedChannel): string {
  const headers = c.headerWords.map((h) => `input.${h.tsName}`).join(", ");
  return code`
    export interface ${c.name}Sections {
      ${c.headerWords.map((h) => `readonly ${h.tsName}: number;`)}
      ${c.sections.map((s) => `readonly ${s.tsName}: ${s.tsWriterInputType};`)}
    }

    /** A new SharedArrayBuffer holding one ${c.name} packet${c.control ? " left READY for the Rust reader" : ""}. */
    export function write${c.name}(input: ${c.name}Sections): SharedArrayBuffer {
      return writeSabPacket(${JSON.stringify(c.name)}, ${c.screamingName}_MAGIC, ${c.screamingName}_VERSION, ${String(c.control)}, [${headers}], [
        ${c.sections.map(renderPacketSectionExpr)}
      ]);
    }
  `;
}

function renderChannelSlotWriter(c: ResolvedChannel): string {
  const headers = c.headerWords.map((h) => `input.${h.tsName}`).join(", ");
  return code`
    export interface ${c.name}Sections {
      ${c.headerWords.map((h) => `readonly ${h.tsName}: number;`)}
      ${c.sections.map((s) => `readonly ${s.tsName}: ${s.tsSlotInputType};`)}
    }

    /** Write one ${c.name} packet into the slot of \`buffer\` and leave it READY. Throws when the slot is busy or the packet does not fit. */
    export function write${c.name}(buffer: SharedArrayBuffer, input: ${c.name}Sections): void {
      writeSabSlotPacket(buffer, ${JSON.stringify(c.name)}, ${c.screamingName}_MAGIC, ${c.screamingName}_VERSION, () => ({
        header: [${headers}],
        sections: [
          ${c.sections.map(renderSlotSectionExpr)}
        ],
      }));
    }
  `;
}

export function renderTsChannel(schema: SabChannelSchema, enums: readonly SabEnumSchema[] = []): string {
  const c = resolveChannel(schema);
  const showHeaderBytes = c.direction === "RustToTypeScript" || c.direction === "TypeScriptToRustSlot";
  const rowByteConsts = c.direction === "RustToTypeScript"
    ? c.sections.flatMap((s) => s.body.kind === "rows" ? [`export const ${c.screamingName}_${s.screamingName}_ROW_BYTES = ${s.body.row.byteStride};`] : [])
    : [];
  const constBlock = code`
    export const ${c.screamingName}_MAGIC = ${c.magicHex};
    export const ${c.screamingName}_VERSION = ${c.versionHex};
    ${showHeaderBytes && `export const ${c.screamingName}_HEADER_BYTES = ${c.headerBytes};`}
    ${rowByteConsts}
  `;
  const bodyBlocks =
    c.direction === "RustToTypeScript" ? renderChannelReader(c)
    : c.direction === "TypeScriptToRust" ? [renderChannelWriter(c)]
    : [renderChannelSlotWriter(c), ...renderChannelReader(c)];
  return joinBlocks([
    tsBanner(c.name), renderChannelImports(c), constBlock, ...bodyBlocks,
    ...enums.map((e) => renderTsEnumBlock(resolveEnum(e))),
  ]);
}

const renderTsInterface = (name: string, fields: readonly ResolvedField[]): string => code`
  export interface ${name} {
    ${fields.map((f) => `${f.tsName}: ${f.tsType};`)}
  }
`;

export function renderTsMirror(schema: SabMirrorSchema, enums: readonly SabEnumSchema[] = []): string {
  const m = resolveMirror(schema);
  const loads = m.fields.map((f) => `const ${f.tsName} = this.#seqlock.${f.seqlockLoader}(w, ${m.dataWordBase + f.wordOffset});`);
  const stores = m.fields.map((f) => `out.${f.tsName} = ${f.tsName};`);
  const body = code`
    import { SabSeqlockReader } from ${JSON.stringify(m.runtimeImportPath)};

    export const ${m.screamingName}_VERSION = ${m.versionHex};
    export const ${m.screamingName}_BYTES = ${m.byteLength};

    ${renderTsInterface(m.name, m.fields)}

    /** Reads the ${m.name} seqlock page Rust publishes (lith::sab mirror). */
    export class ${m.name}Reader {
      readonly #seqlock: SabSeqlockReader;
      constructor(buffer: SharedArrayBuffer, base: number = 0) {
        this.#seqlock = new SabSeqlockReader(buffer, base, ${m.wordCount}, ${m.screamingName}_VERSION, ${JSON.stringify(m.name)});
      }
      /** One whole publication into \`out\`; false when all ${SAB_MIRROR_RETRIES} attempts overlapped a write. */
      read(out: ${m.name}): boolean {
        return this.#seqlock.read((w, version) => {
          ${loads}
          if (!this.#seqlock.stable(version)) return false;
          ${stores}
          return true;
        });
      }
    }
  `;
  return joinBlocks([tsBanner(m.name), body, ...enums.map((e) => renderTsEnumBlock(resolveEnum(e)))]);
}

export function renderTsPages(schema: SabPagesSchema, enums: readonly SabEnumSchema[] = []): string {
  const p = resolvePages(schema);
  const controlLoads = p.controlFields.map(
    (f) => `const ${f.tsName} = this.#seqlock.${f.seqlockLoader}(c, ${p.controlDataWordBase + f.wordOffset});`,
  );
  const controlStores = p.controlFields.map((f) => `control.${f.tsName} = ${f.tsName};`);
  const methods = p.tables.map((t) => code`
    /** Row \`slot\` (within its page) of ${t.schemaName}; false when all ${SAB_MIRROR_RETRIES} attempts overlapped a write. */
    ${t.readMethodName}(page: Uint32Array, slot: number, row: ${t.tsRowInterface}, control: ${p.name}Control): boolean {
      const base = slot * ${t.row.wordStride};
      return this.#seqlock.read((c, version) => {
        ${t.row.fields.map((f) => `const ${f.tsName} = this.#seqlock.${f.seqlockLoader}(page, base + ${f.wordOffset});`)}
        ${controlLoads}
        if (!this.#seqlock.stable(version)) return false;
        ${t.row.fields.map((f) => `row.${f.tsName} = ${f.tsName};`)}
        ${controlStores}
        return true;
      });
    }
  `);
  const head = code`
    import { SabSeqlockReader } from ${JSON.stringify(p.runtimeImportPath)};

    export const ${p.screamingName}_VERSION = ${p.versionHex};
    export const ${p.screamingName}_PAGE_ROWS = ${p.pageRows};
  `;
  const readerClass = code`
    /** Reads rows of the ${p.name} pages Rust publishes (lith::sab pages). */
    export class ${p.name}Reader {
      readonly #seqlock: SabSeqlockReader;
      constructor(control: SharedArrayBuffer) {
        this.#seqlock = new SabSeqlockReader(control, 0, ${p.controlWords}, ${p.screamingName}_VERSION, ${JSON.stringify(p.name)});
      }
      ${methods}
    }
  `;
  return joinBlocks([
    tsBanner(p.name), head, renderTsInterface(`${p.name}Control`, p.controlFields),
    ...p.tables.map((t) => renderTsInterface(t.tsRowInterface, t.row.fields)),
    readerClass, ...enums.map((e) => renderTsEnumBlock(resolveEnum(e))),
  ]);
}

function renderTsEnumBlock(e: ResolvedEnum): string {
  if (e.tsSyntax === "erasable") {
    return code`
      /** lith::sab ${e.kind} \`${e.name}\` (tools/wire/sab-schemas.ts). */
      export const ${e.name} = {
        ${e.variants.map((v) => `${v.name}: ${v.tsFormattedValue},`)}
      } as const;
      export type ${e.name} = (typeof ${e.name})[keyof typeof ${e.name}];
    `;
  }
  return code`
    /** lith::sab ${e.kind} \`${e.name}\` (Rust). */
    export const enum ${e.name} {
      ${e.variants.map((v) => `${v.name} = ${v.tsFormattedValue},`)}
    }
  `;
}

// ---- Safe Rust `.gen.rs` Renderer (Multi-line, Zero `unsafe`, Zero `global_asm!`) ----

const rustDeriveAttr = (derives: readonly string[]): string => (derives.length > 0 ? `#[derive(${derives.join(", ")})]` : "");

const renderRustFieldsSlice = (fields: readonly ResolvedField[], sab: string): string => code`
  &[
      ${fields.map((f) => `${sab}::schema::Field { name: ${JSON.stringify(f.schemaName)}, scalar: ${sab}::schema::Scalar::${f.rustScalarVariant} },`)}
  ]
`;

const renderRustRowImpl = (name: string, fields: readonly ResolvedField[], sab: string): string => code`
  impl ${sab}::schema::Row for ${name} {
      const FIELDS: &'static [${sab}::schema::Field] = ${renderRustFieldsSlice(fields, sab)};

      fn encode(&self, out: &mut [u32]) {
          ${fields.map((f) => f.rustEncodeStmt)}
      }

      fn decode(words: &[u32]) -> Self {
          Self {
              ${fields.map((f) => `${f.rustName}: ${rustFieldDecodeExpr(f, sab)},`)}
          }
      }
  }
`;

const renderRustSchemaAssert = (name: string, versionHex: string, sab: string): string => code`
  const _: () = {
      assert!(
          ${name}::SCHEMA.version() == ${versionHex}
              && ${sab}::slot::FREE == ${SAB_SLOT_FREE}
              && ${sab}::slot::WRITING == ${SAB_SLOT_WRITING}
              && ${sab}::slot::READY == ${SAB_SLOT_READY}
              && ${sab}::slot::CONTROL == ${SAB_SLOT_CONTROL}
              && ${sab}::mirror::DATA == ${SAB_MIRROR_DATA}
              && ${sab}::mirror::RETRIES == ${SAB_MIRROR_RETRIES}
      );
  };
`;

const renderRustRow = (row: ResolvedRow, sab: string): string => code`
  ${row.reprC && "#[repr(C)]"}
  ${row.allowNonSnakeCase && "#[allow(non_snake_case)]"}
  ${rustDeriveAttr(row.derives)}
  pub struct ${row.name} {
      ${row.fields.map((f) => `pub ${f.rustName}: ${rustScalarType(f.scalar, sab)},`)}
  }

  ${renderRustRowImpl(row.name, row.fields, sab)}
`;

function renderRustChannel(c: ResolvedChannel, sab: string): string {
  const structFields = [
    ...c.headerWords.map((h) => `pub ${h.schemaName}: u32,`),
    ...c.sections.map((s) => {
      const ty = s.body.kind === "fixed" ? `::std::vec::Vec<${s.body.element}>`
        : s.body.kind === "pool" ? `${sab}::BytePool`
        : `::std::vec::Vec<${s.body.rustRowType}>`;
      return `pub ${s.schemaName}: ${ty},`;
    }),
  ];
  const sectionLiterals = c.sections.map((s) => {
    const body = s.body.kind === "fixed" ? `${sab}::schema::Body::Fixed(${sab}::schema::Element::${s.body.rustElementVariant})`
      : s.body.kind === "pool" ? `${sab}::schema::Body::Pool`
      : `${sab}::schema::Body::Rows(<${s.body.rustRowType} as ${sab}::schema::Row>::FIELDS)`;
    return code`
      ${sab}::schema::Section {
          name: ${JSON.stringify(s.schemaName)},
          id: ${s.id},
          body: ${body},
      },
    `;
  });
  const decodeFields = [
    ...c.headerWords.map((h) => `${h.schemaName}: packet.word(${h.packetByteOffset}),`),
    ...c.sections.map((s) => `${s.schemaName}: ${sab}::schema::SectionData::read(&packet, ${s.index})?,`),
  ];
  const headerSlice = c.headerWords.map((h) => JSON.stringify(h.schemaName)).join(", ");
  const encodeHeaders = c.headerWords.map((h) => `self.${h.schemaName}`).join(", ");
  const encodeSections = c.sections.map((s) => `&self.${s.schemaName} as &dyn ${sab}::schema::SectionData,`);
  return code`
    ${rustDeriveAttr(c.derives)}
    pub struct ${c.name} {
        ${structFields}
    }

    #[allow(dead_code)]
    impl ${c.name} {
        pub const SCHEMA: ${sab}::schema::Channel = ${sab}::schema::Channel {
            name: ${JSON.stringify(c.name)},
            magic: *b${JSON.stringify(c.magicAscii)},
            major: ${c.major},
            version: ${c.versionHex},
            direction: ${sab}::schema::Direction::${c.direction},
            control: ${String(c.control)},
            header: &[${headerSlice}],
            sections: &[
                ${sectionLiterals}
            ],
            typescript: ${JSON.stringify(c.tsPath)},
        };
        ${c.sections.map((s) => `pub const ${s.schemaName.toUpperCase()}: usize = ${s.index};`)}

        pub fn encode(&self) -> ${sab}::Result<::std::vec::Vec<u8>> {
            Self::SCHEMA.encode(
                &[${encodeHeaders}],
                &[
                    ${encodeSections}
                ],
            )
        }

        pub fn decode(packet: &[u8]) -> ${sab}::Result<Self> {
            let packet = ${sab}::schema::Packet::new(packet);
            Ok(Self {
                ${decodeFields}
            })
        }
    }

    ${renderRustSchemaAssert(c.name, c.versionHex, sab)}
  `;
}

const renderRustMirror = (m: ResolvedMirror, sab: string): string => code`
  ${rustDeriveAttr(m.derives)}
  pub struct ${m.name} {
      ${m.fields.map((f) => `pub ${f.rustName}: ${rustScalarType(f.scalar, sab)},`)}
  }

  ${renderRustRowImpl(m.name, m.fields, sab)}

  #[allow(dead_code)]
  impl ${m.name} {
      pub const SCHEMA: ${sab}::schema::Mirror = ${sab}::schema::Mirror {
          name: ${JSON.stringify(m.name)},
          major: ${m.major},
          version: ${m.versionHex},
          fields: <Self as ${sab}::schema::Row>::FIELDS,
          typescript: ${JSON.stringify(m.tsPath)},
      };
  }

  ${renderRustSchemaAssert(m.name, m.versionHex, sab)}
`;

function renderRustPages(p: ResolvedPages, sab: string): string {
  const vis = p.privateFields ? "" : "pub ";
  const structFields = [
    ...p.controlFields.map((f) => `${vis}${f.rustName}: ${rustScalarType(f.scalar, sab)},`),
    ...p.tables.map((t) => `${vis}${t.schemaName}: ::std::vec::Vec<${t.rustRowType}>,`),
  ];
  const tableLiterals = p.tables.map((t) => code`
    ${sab}::schema::Table {
        name: ${JSON.stringify(t.schemaName)},
        fields: <${t.rustRowType} as ${sab}::schema::Row>::FIELDS,
    },
  `);
  return code`
    #[allow(dead_code)]
    pub struct ${p.name} {
        ${structFields}
    }

    #[allow(dead_code)]
    impl ${p.name} {
        pub const SCHEMA: ${sab}::schema::Pages = ${sab}::schema::Pages {
            name: ${JSON.stringify(p.name)},
            major: ${p.major},
            version: ${p.versionHex},
            control: ${renderRustFieldsSlice(p.controlFields, sab)},
            page_rows: ${p.pageRows},
            tables: &[
                ${tableLiterals}
            ],
            typescript: ${JSON.stringify(p.tsPath)},
        };
        ${p.controlFields.map((f) => `pub const ${f.screamingName}: usize = ${SAB_MIRROR_DATA + f.byteOffset};`)}
    }

    ${renderRustSchemaAssert(p.name, p.versionHex, sab)}
  `;
}

function renderRustEnum(e: ResolvedEnum): string {
  const maskMethod = e.kind === "flags"
    ? code`
        pub const fn in_mask(self, mask: ${e.rustRepr}) -> bool {
            mask & self as ${e.rustRepr} != 0
        }
      `
    : "";
  const constAliases = e.rustScreamingConsts
    ? e.variants.map((v) => `pub const ${v.screamingName}: ${e.rustRepr} = ${e.name}::${v.name} as ${e.rustRepr};`)
    : [];
  return code`
    #[repr(${e.rustRepr})]
    ${rustDeriveAttr(e.derives)}
    pub enum ${e.name} {
        ${e.variants.map((v) => `${v.name} = ${v.value},`)}
    }

    #[allow(dead_code)]
    impl ${e.name} {
        pub const fn from_${e.rustRepr}(value: ${e.rustRepr}) -> Option<Self> {
            match value {
                ${e.variants.map((v) => `${v.value} => Some(Self::${v.name}),`)}
                _ => None,
            }
        }
        ${maskMethod}
    }
    ${constAliases}
  `;
}

export function renderRustModule(mod: SabRustModuleSpec): string {
  const sab = mod.sabCratePath;
  return joinBlocks([
    "// AUTO-GENERATED from tools/wire/sab-schemas.ts (`node tools/gen.mjs --only sab`). DO NOT EDIT.",
    ...mod.rows.map((r) => renderRustRow(resolveRow(r), sab)),
    ...mod.definitions.map((d) =>
      d.kind === "channel" ? renderRustChannel(resolveChannel(d), sab)
      : d.kind === "mirror" ? renderRustMirror(resolveMirror(d), sab)
      : renderRustPages(resolvePages(d), sab)),
    ...mod.enums.map((e) => renderRustEnum(resolveEnum(e))),
  ]);
}

export function renderSabTypescriptFiles(
  defs: readonly SabDefinition[] = SAB_DEFINITIONS,
  enums: readonly SabEnumSchema[] = SAB_ENUMS,
): Map<string, string> {
  const enumsByFile = new Map<string, SabEnumSchema[]>();
  for (const e of enums) enumsByFile.set(e.ts, [...(enumsByFile.get(e.ts) ?? []), e]);
  const out = new Map<string, string>();
  for (const d of defs) {
    const runtimePath = d.kind === "channel" ? resolveChannel(d).runtimeTsPath
      : d.kind === "mirror" ? resolveMirror(d).runtimeTsPath
      : resolvePages(d).runtimeTsPath;
    if (!out.has(runtimePath)) out.set(runtimePath, SAB_RUNTIME_SOURCE);
    const attached = [...(enumsByFile.get(d.ts) ?? [])].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    enumsByFile.delete(d.ts);
    const rendered = d.kind === "channel" ? renderTsChannel(d, attached)
      : d.kind === "mirror" ? renderTsMirror(d, attached)
      : renderTsPages(d, attached);
    out.set(d.ts, rendered);
  }
  for (const [tsPath, remaining] of enumsByFile) {
    const sorted = [...remaining].sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
    out.set(tsPath, joinBlocks([tsBanner(tsPath), ...sorted.map((e) => renderTsEnumBlock(resolveEnum(e)))]));
  }
  return out;
}

export function sabGeneratedFiles(): Map<string, string> {
  const out = renderSabTypescriptFiles(SAB_DEFINITIONS, SAB_ENUMS);
  for (const mod of SAB_RUST_MODULES) out.set(mod.path, renderRustModule(mod));
  return out;
}
