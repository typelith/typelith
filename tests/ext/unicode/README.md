# unicode

Vectors of the Unicode Character Database 17.0.0, Unicode-3.0, for segmentation, normalization and case mapping.

```sh
node tools/ext-source/run.mjs unicode
```

The text engine of Lapis runs the same files:

```sh
LITH_EXT_CACHE=<cache> cargo test -p lapis-edit --test ext_unicode -- --ignored
```
