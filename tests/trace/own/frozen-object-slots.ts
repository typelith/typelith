class Cell {
  n = 1;
  value?: string | undefined = "old";
}
function writeN(o: Cell): void { o.n = 2; }
function writeValue(o: { value?: string | undefined }): void { o.value = "new"; }
const cell = new Cell();
delete cell.value;
Object.freeze(cell);
try { writeN(cell); } catch (e) { console.log(e instanceof TypeError); }
try { writeValue(cell); } catch (e) { console.log(e instanceof TypeError); }
console.log(cell.n, Object.keys(cell).join(","));
