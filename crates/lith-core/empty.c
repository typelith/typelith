// Archive fallback for programs without asset imports, including Rust tests.
// The linker resolves a program's strong definition before searching liblith.a.
#if !defined(_MSC_VER)
__attribute__((weak))
#else
__declspec(selectany)
#endif
const unsigned long long __lith_assets_table[2] = {16, 0};
