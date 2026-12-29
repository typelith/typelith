let fired = 0;
function cancelled(): void { fired++; }
for (let i = 0; i < 100000; i++) clearTimeout(setTimeout(cancelled, 1));
setTimeout(() => console.log("cancelled callbacks fired", fired), 1);
