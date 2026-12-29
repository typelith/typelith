const name = "original";
const resource = {
  [Symbol.dispose]: (): void => console.log(name),
};
{
  using item = resource;
  item[Symbol.dispose] = () => console.log("replacement");
}
{ using item = resource; }
