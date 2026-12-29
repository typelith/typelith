#include <stdarg.h>
typedef struct { double x; int y; } Mixed;
typedef struct { float x, y, z; } Triple;
typedef struct { double x, y; } Pair;
typedef struct { Pair a, b; } Quad;
typedef struct { unsigned char x, y, z; } Tiny;
typedef struct { unsigned char tag; Mixed m; long long n; } Large;
typedef struct { int x; float y; } Merge;
typedef struct { void *p; unsigned short n; } Address;

Mixed mix(Mixed a, int k) { return (Mixed){a.x + k, a.y - k}; }
Mixed (*get_mix(void))(Mixed, int) { return mix; }
Triple triple(Triple a) { return (Triple){a.z, a.x, a.y}; }
Quad quad(Quad q) { return (Quad){q.b, q.a}; }
Tiny tiny(Tiny a) { return (Tiny){a.z, a.y, a.x}; }
Large large(Large l, Mixed a) { l.tag++; l.m.x += a.x; l.m.y += a.y; l.n -= 2; return l; }
Merge merge(Merge m) { return (Merge){m.x - 1, m.y * 2}; }
Address addr(Address a) { a.n++; return a; }
double spill(int a, int b, int c, int d, int e, int f, Mixed m, double tail) {
  return a+b+c+d+e+f+m.x+m.y+tail;
}
double varied(Mixed a, ...) {
  va_list args;
  va_start(args, a);
  Mixed b = va_arg(args, Mixed);
  double c = va_arg(args, double);
  va_end(args);
  return a.x + a.y + b.x + b.y + c;
}

typedef float Vec __attribute__((vector_size(16)));
typedef struct { Vec x, y; } Vectors;
Vectors vectors(Vectors v) {
  return (Vectors){v.y - v.x, v.y + v.x};
}
