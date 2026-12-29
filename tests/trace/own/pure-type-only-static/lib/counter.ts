export class Counter {
  static count = 5;
  static label: string = "counter#" + Counter.count;
  read(): number { return Counter.count; }
}
