# What an inspected program keeps for its client

A program that runs with the inspector never waits for the client to read. What it has to say goes into one queue for each connection, and a thread of its own writes the queue to the socket. This document says what is kept there and elsewhere, for how long, and what you see when something was not kept. [Getting started](../getting-started.md#the-development-session) describes the commands.

## The queue

It holds 8 MB, and always at least one message.

| What | When the queue is full |
| --- | --- |
| Events of a stream: console messages, log entries, and the events of a network request while it runs | The oldest are left out |
| Replies, uncaught errors, pauses and resumes, the end of a network request, scripts, breakpoints and changes of the UI tree | Nothing is left out. When 8 MB of these wait, the program closes the connection and says so on its standard error |

The number of events left out is sent before the next message, and the console of the client shows a warning "N events lost". An event larger than one message (16 MB) is counted in the same way. A heap snapshot is made into messages one at a time as they are written, so it need not fit into the queue; while one is on its way, another request for one fails.

Before the program ends, by running out of work, by an uncaught error, by `process.exit()` or by a trap or panic of the runtime, it waits until `lith` says that it has read everything. Writing it is not enough: `lith` answers some messages, and an answer to a program that is gone would discard what was not read yet. A client that takes nothing for 10 seconds is given up. A program that a signal such as `SIGSEGV` or `SIGKILL` ends loses what had not been read.

## Profiles

While a client takes a CPU profile, a timer says when a sample is due, each millisecond unless the client asks for another interval, and the next statement of the program takes it. A sample stands for the time until the next one, so a long call into the runtime counts for the statement before it. Without a profile there is no timer.

| What | Bound | At the bound |
| --- | --- | --- |
| CPU samples | 65,536 | The oldest are left out |
| Code positions that the CPU samples name | 65,536 | The oldest samples are left out until the rest fits |
| Stacks of the allocation sampler | 65,536 nodes of its tree | A new stack counts for its deepest caller that the tree has |

When a profile is read, the console warns with the number: "N CPU samples lost" or "N allocation stack tails lost".

## Objects

An object that the client was shown is not freed while the client can still ask about it. Objects that the client expanded stay until it releases them or their group (the console's group also when the console is cleared or `Runtime` is disabled), or until it disconnects. Those of a pause are released when the program resumes. Of the arguments of console messages, the last 1,000 for each client are kept.

## The network

`fetch`, the servers and WebSocket have one code in an inspected program and in a shipped one. Where a debugger can look, they call it behind one branch, and nothing is copied for a client before one has enabled the `Network` domain. A client sees what starts from then on: nothing of a request or a socket that was there before, also not its later messages.

| What | Bound | At the bound |
| --- | --- | --- |
| Response bodies | 8 MB each, 64 MB in all | A longer body is not kept, and asking for it says so. The least recently used go first |
| One WebSocket or `EventSource` message | 1 MiB | It is cut, and the console warns: "N bytes of WebSocket messages lost" |

Request bodies are not kept.
