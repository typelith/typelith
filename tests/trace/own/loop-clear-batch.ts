let sibling = 0;
setTimeout(() => {
  console.log("first");
  clearTimeout(sibling);
  setTimeout(() => console.log("replacement"), 0);
}, 1);
sibling = setTimeout(() => console.log("cancelled"), 1);
setTimeout(() => console.log("survivor"), 1);
