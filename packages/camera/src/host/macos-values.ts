import { PlatformError } from "@lapisui/capability-types";

// AVAuthorizationStatus raw values: 0 notDetermined, 1 restricted, 2 denied, 3 authorized.
export function permission(status: bigint): "prompt" | "granted" | "denied" | "restricted" {
  switch (status) {
    case 0n: return "prompt";
    case 1n: return "restricted";
    case 2n: return "denied";
    case 3n: return "granted";
    default: throw new PlatformError("INTERNAL", "unknown camera authorization status");
  }
}

// AVMetadataObjectType raw values. Request only types the input actually offers.
// The Web names group the checksum and compact variants with their parent format.
export function barcodeFormat(type: string): string | undefined {
  switch (type) {
    case "org.iso.QRCode": case "org.iso.MicroQR": return "qr_code";
    case "org.iso.Aztec": return "aztec";
    case "Codabar": return "codabar";
    case "org.iso.Code39": case "org.iso.Code39Mod43": return "code_39";
    case "com.intermec.Code93": return "code_93";
    case "org.iso.Code128": return "code_128";
    case "org.iso.DataMatrix": return "data_matrix";
    case "org.gs1.EAN-8": return "ean_8";
    case "org.gs1.EAN-13": return "ean_13";
    case "org.ansi.Interleaved2of5": case "org.gs1.ITF14": return "itf";
    case "org.iso.PDF417": case "org.iso.MicroPDF417": return "pdf417";
    case "org.gs1.UPC-E": return "upc_e";
    case "org.gs1.GS1DataBar": return "gs1_databar";
    case "org.gs1.GS1DataBarExpanded": return "gs1_databar_expanded";
    case "org.gs1.GS1DataBarLimited": return "gs1_databar_limited";
    default: return undefined;
  }
}

export function selectedTypes(available: readonly string[], formats?: readonly string[]): string[] {
  const selected = available.filter(type => {
    const name = barcodeFormat(type);
    return name !== undefined && (formats === undefined || formats.includes(name));
  });
  if (!selected.length) throw new PlatformError("UNSUPPORTED_OPTION", "no requested barcode format is available");
  return selected;
}
