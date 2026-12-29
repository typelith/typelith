class Box { value = 1; }
function use(box: Box) { console.log(box.value); }
function beforeInit() {
  for (let i = 0; i < 0; i++) use(g);
}
beforeInit();
let g: Box = new Box();
use(g);
