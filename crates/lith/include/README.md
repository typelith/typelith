# Embedding a program in a native host

`lith_embed.h` declares the functions with which a C or Swift host runs a Typelith program and sends it messages. They are part of every runtime archive.

`lith_main` runs the program on the calling thread and returns its exit code. Its callback receives a reference that other threads may use to post messages or to ask the program to exit. The host releases each reference it owns. The comments of the header give the ownership of each argument; `crates/lith-core/tests/program/embed_host.c` is a small host.
