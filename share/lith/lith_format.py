"""LLDB: command script import /prefix/share/lith/lith_format.py
GDB: source /prefix/share/lith/lith_format.py

Read only target memory, including core files. Layouts follow lith-abi/abi.gen.rs
on Lith's 64-bit little-endian targets. Bound every preview, including cycles.
"""
import json
import struct


# The key of the internal field of a Map or Set of std, as `string` prints it (inspect_heap::COLLECTION_TABLE).
COLLECTION_TABLE = json.dumps("@\x02table")


class Preview:
    def __init__(self, read, symbol):
        self.read = read
        self.symbol = symbol

    def uint(self, address, size=4):
        return int.from_bytes(self.read(address, size), "little")

    def word(self, address):
        return self.uint(address, 8)

    def number(self, bits):
        return str(struct.unpack("<d", bits.to_bytes(8, "little"))[0])

    def value(self, bits, depth=0):
        if bits < 6:
            return ("null", "undefined", "false", "true", "<exception>", "<hole>")[bits]
        if bits >= 1 << 49:
            return self.number(bits - (1 << 49))
        if bits < 4096:
            return hex(bits)
        return self.heap(bits, depth)

    def string(self, p, kind):
        length = self.uint(p + (16 if kind == 3 else 8))
        size = length * (2 if kind == 2 else 1)
        raw = self.read(p + (32 if kind == 3 else 16), min(size, 160)) if size else b""
        text = raw.decode(("ascii", "utf-16-le", "utf-8")[kind - 1], "replace")
        return json.dumps(text + ("…" if size > len(raw) else ""), ensure_ascii=False)

    def heap(self, p, depth=0):
        if not p:
            return "null"
        kind = self.uint(p + 4) & 0xffffff
        if kind in (1, 2, 3):
            return self.string(p, kind)
        if depth >= 2:
            return "…"
        if kind in (4, 5):
            n, data = self.uint(p + 8), self.word(p + 16)
            items = []
            for i in range(min(n, 6)):
                bits = self.word(data + 8 * i)
                items.append(self.number(bits) if kind == 5 else self.value(bits, depth + 1))
            return f"Array({n}) [" + ", ".join(items + (["…"] if n > 6 else [])) + "]"
        if kind in (17, 18, 19):
            entries, used, size = self.word(p + 16), self.uint(p + 24), self.uint(p + 32)
            items = []
            for i in range(min(used, 32)):
                entry = entries + 16 * i
                key = self.word(entry)
                if key == 5:  # tombstone
                    continue
                item = self.value(key, depth + 1)
                if kind != 18:
                    item += (" => " if kind == 17 else ": ") + self.value(self.word(entry + 8), depth + 1)
                items.append(item)
                if len(items) == 6:
                    break
            if len(items) < size:
                items.append("…")
            return ("Map", "Set", "Record")[kind - 17] + f"({size}) {{" + ", ".join(items) + "}"
        return self.object_fields(p, kind, depth)

    def object_fields(self, p, kind, depth):
        label = f"Object#{kind}"
        program = self.symbol("lithprog_info")
        if not program or kind >= self.uint(program + 16):
            return label
        info = self.word(program + 8) + kind * 80
        if self.uint(info) != 1:  # only ordinary slot objects
            return label
        brand = (self.uint(info + 4) & 60) >> 2
        slots, kinds = self.uint(info + 8), self.word(info + 16)
        count, members = self.uint(info + 40), self.word(info + 48)
        fields = []
        for i in range(min(count, 32)):
            member = members + 56 * i
            slot, flags = self.uint(member + 8), self.uint(member + 12)
            if not 0 < slot < slots or flags & 0xe:
                continue  # method or accessor
            name = self.heap(self.word(member), depth + 1)
            if flags & 0x100 and name != COLLECTION_TABLE:
                continue  # hidden
            rep = self.uint(kinds + slot, 1)
            address = p + 8 + slot * 8
            if rep == 0:
                bits = self.word(address)
                # Match the std Map/Set wrapper only when its backing table
                # agrees with the runtime brand (inspect_heap::collection).
                if brand in (9, 10) and name == COLLECTION_TABLE and 4096 <= bits < 1 << 49:
                    if self.uint(bits + 4) & 0xffffff == brand + 8:
                        return self.heap(bits, depth)
                if flags & 0x100:
                    continue
                val = self.value(bits, depth + 1)
            elif rep == 1:
                val = self.number(self.word(address))
            elif rep == 2:
                val = "true" if self.uint(address) else "false"
            elif rep == 3:
                val = str(int.from_bytes(self.read(address, 4), "little", signed=True))
            else:
                continue
            fields.append(name + ": " + val)
            if len(fields) == 6:
                if i + 1 < count:
                    fields.append("…")
                break
        return label + " {" + ", ".join(fields) + "}"


def summary(val, _dict):
    import lldb
    target = val.GetTarget()

    def read(p, size):
        error = lldb.SBError()
        data = val.GetProcess().ReadMemory(p, size, error)
        if error.Fail() or len(data) != size:
            raise ValueError(error.GetCString())
        return data

    def symbol(name):
        match = target.FindSymbols(name).GetContextAtIndex(0).GetSymbol()
        return match.GetStartAddress().GetLoadAddress(target) if match.IsValid() else None

    printer = Preview(read, symbol)
    try:
        if val.GetTypeName() == "Value":
            bits = val.GetChildMemberWithName("bits")
            if bits.GetError().Fail():
                return "<unavailable>"
            return printer.value(bits.GetValueAsUnsigned())
        return printer.heap(val.GetValueAsUnsigned() if val.TypeIsPointerType() else val.GetLoadAddress())
    except (ValueError, OverflowError):
        return "<unreadable>"


def __lldb_init_module(debugger, _dict):
    for name in ("Value", "ObjectHeader *", "StringHeader", "ArrayObject", "SlotObject"):
        debugger.HandleCommand(f'type summary add -p -F {__name__}.summary "{name}"')


if __name__ == "__main__":
    import gdb
    import gdb.printing

    class LithPrinter:
        def __init__(self, val):
            self.val = val

        def to_string(self):
            def read(p, size):
                return bytes(gdb.selected_inferior().read_memory(p, size))

            def symbol(name):
                try:
                    return int(gdb.parse_and_eval("&" + name))
                except gdb.error:
                    return None

            printer = Preview(read, symbol)
            try:
                if self.val.type.code == gdb.TYPE_CODE_PTR:
                    return printer.heap(int(self.val))
                if self.val.type.tag == "Value":
                    return printer.value(int(self.val["bits"]))
                return printer.heap(int(self.val.address))
            except (gdb.error, ValueError, OverflowError):
                return "<unreadable>"

    class LithLookup(gdb.printing.PrettyPrinter):
        def __call__(self, val):
            ty = val.type.strip_typedefs()
            if ty.code == gdb.TYPE_CODE_PTR and ty.target().tag == "ObjectHeader":
                return LithPrinter(val)
            if ty.code == gdb.TYPE_CODE_STRUCT and ty.tag in ("Value", "StringHeader", "ArrayObject", "SlotObject"):
                return LithPrinter(val)
            return None

    gdb.printing.register_pretty_printer(None, LithLookup("lith"), replace=True)
