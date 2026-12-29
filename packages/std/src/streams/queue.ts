// Shared FIFO for stream and async-generator requests. Capacity is a power of two.
// Use length to distinguish an empty queue from a queued undefined.
const INITIAL_CAPACITY = 8;

export class RingQueue<T> {
  private slots: (T | undefined)[] = new Array<T | undefined>(INITIAL_CAPACITY);
  private head: number = 0;
  private count: number = 0;

  get length(): number {
    return this.count;
  }

  enqueue(value: T): void {
    const capacity = this.slots.length;
    if (this.count === capacity) {
      const grown = new Array<T | undefined>(capacity * 2);
      for (let i = 0; i < capacity; i++) {
        grown[i] = this.slots[(this.head + i) & (capacity - 1)];
      }
      this.slots = grown;
      this.head = 0;
    }
    this.slots[(this.head + this.count) & (this.slots.length - 1)] = value;
    this.count++;
  }

  peek(): T | undefined {
    return this.count === 0 ? undefined : this.slots[this.head];
  }

  dequeue(): T | undefined {
    if (this.count === 0) return undefined;
    const value = this.slots[this.head];
    this.slots[this.head] = undefined;
    this.count--;
    if (this.count === 0) {
      this.head = 0;
      if (this.slots.length > INITIAL_CAPACITY) {
        this.slots = new Array<T | undefined>(INITIAL_CAPACITY);
      }
    } else {
      this.head = (this.head + 1) & (this.slots.length - 1);
    }
    return value;
  }

}
