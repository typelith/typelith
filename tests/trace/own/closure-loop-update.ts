// AD71-01. A missing condition must not change the capture/update order.
function collect(): void {
  const fns: (() => number)[] = [];
  for (let i = 0; ; i = i + 1) {
    if (i < 3) fns[i] = () => i;
    else break;
  }
  console.log(fns[0]!(), fns[1]!(), fns[2]!());

  const jumps: (() => number)[] = [];
  let cleanups = 0;
  outer: for (let i = 0; i < 3; i++) {
    jumps.push(() => i);
    if (i === 0) continue;
    try {
      for (let j = 0; j < 1; j++) continue outer;
    } finally {
      cleanups++;
    }
  }
  console.log(jumps[0]!(), jumps[1]!(), jumps[2]!(), cleanups);

  // Body writes belong to the old environment, even with no update clause.
  const body: (() => number)[] = [];
  for (let i = 0; i < 3;) {
    body.push(() => i);
    i++;
  }
  console.log(body[0]!(), body[1]!(), body[2]!());

  // The initializer closure retains its own cell across the first test.
  for (let i = 0, first = () => i; ++i < 3; ) console.log(first(), i);
}
collect();
