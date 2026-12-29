function mk(): (x: number) => string {
  return (x: number): string => "show " + x;
}
export const show = mk();
