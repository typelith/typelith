import { computed, effect, signal } from '../../src/signals/index.js';

const count = signal(1), next = computed(() => count.value + 1), twice = computed(() => next.value * 2), seen: number[] = [];
console.log(twice.value);
effect(() => { seen.push(twice.value); });
count.value = 4;
console.log(twice.value, seen.join());
