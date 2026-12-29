# Security

Please report a vulnerability privately, through **Security → Report a vulnerability** of the GitHub repository, not in a public issue.
Name the version or commit, the platform, and a program that shows the problem.

In scope are, for example:

- a program accepted by the compiler that corrupts memory, or reads a value as a type it does not have, without `lith:ffi`
- a hole in the standard library's parsing of untrusted input, TLS, HTTP or cryptography
- a tool command that runs code or writes files it should not

Only the latest version gets fixes. There is no bounty.
