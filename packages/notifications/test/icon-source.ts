// Shared by the programs under test/linux, test/windows and test/android.
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGP4z8AAAAMBAQDJ/pLvAAAAAElFTkSuQmCC";

export const icon = {
  name: "dot.png", mimeType: "image/png", size: null, replay: "reopen",
  openStream: async () => new Blob([Uint8Array.from(atob(PNG), c => c.charCodeAt(0))]).stream(),
} as const;
export const notIcon = { ...icon, name: "dot.svg", openStream: async () => new Blob(["<svg/>"]).stream() };
