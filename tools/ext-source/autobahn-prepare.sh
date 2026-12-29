#!/usr/bin/env bash
# Assembles wstest (PyPy 2.7 and pinned pure-Python dependencies) in a directory of its own.
# No upstream setup.py or install script runs: wheels are unzipped, sdists are copied as sources.
# Needs bzip2.
set -euo pipefail
B="${1:-$HOME/.cache/lith/test-sources/autobahn}"
mkdir -p "$B/dl"
get() { [ -f "$B/dl/$1" ] || curl -fsSL --proto =https --retry 3 -o "$B/dl/$1" "$2"; echo "$3  $B/dl/$1" | sha256sum -c --quiet; }
pypi() { # name version file sha256
  [ -f "$B/dl/$3" ] || { u=$(curl -fsSL "https://pypi.org/pypi/$1/$2/json" | grep -o "https://files.pythonhosted.org/packages/[^\"]*/$3" | head -1); curl -fsSL --proto =https -o "$B/dl/$3" "$u"; }
  echo "$4  $B/dl/$3" | sha256sum -c --quiet; }
get pypy.tar.bz2 https://downloads.python.org/pypy/pypy2.7-v7.3.19-aarch64.tar.bz2 fe89d4fd4af13f76dfe7315975003518cf176520e3ccec1544a88d174f50910e
rev=9afe7cf359e27cc6bdadc2a3d6926439b215abc9
get suite.tar.gz "https://codeload.github.com/crossbario/autobahn-testsuite/tar.gz/$rev" 03e5829378568b26c4c1b8e8d5a04efce6a4caba91f6060eca590b06f265d747
pypi Automat 0.8.0 Automat-0.8.0-py2.py3-none-any.whl 81c93c55d2742c55e74e6497a48e048a859fa01d7aa0b91a032be432229837e2
pypi Jinja2 2.11.3 Jinja2-2.11.3-py2.py3-none-any.whl 03e47ad063331dd6a3f04a43eddca8a966a26ba0c5b7207a9a9e4e08f1b29419
pypi MarkupSafe 1.1.1 MarkupSafe-1.1.1.tar.gz 29872e92839765e546828bb7754a68c418d927cd064fd4708fab9fe9c8bb116b
pypi PyHamcrest 1.9.0 PyHamcrest-1.9.0-py2.py3-none-any.whl 6b672c02fdf7470df9674ab82263841ce8333fb143f32f021f6cb26f0e512420
pypi Twisted 19.10.0 Twisted-19.10.0.tar.bz2 7394ba7f272ae722a74f3d969dcf599bc4ef093bc392038748a490f1724a515d
pypi attrs 19.3.0 attrs-19.3.0-py2.py3-none-any.whl 08a96c641c3a74e44eb59afb61a24f2cb9f4d7188748e76ba4bb5edfa3cb7d1c
pypi autobahn 0.10.9 autobahn-0.10.9.tar.gz 3fecc1e2a26a0421128ddcfb4e577f0bc669dd65d0e0fdad1c773965cbcef75a
pypi constantly 15.1.0 constantly-15.1.0-py2.py3-none-any.whl dd2fa9d6b1a51a83f0d7dd76293d734046aa176e384bf6e33b7e44880eb37c5d
pypi hyperlink 19.0.0 hyperlink-19.0.0-py2.py3-none-any.whl ab4a308feb039b04f855a020a6eda3b18ca5a68e6d8f8c899cbe9e653721d04f
pypi idna 2.10 idna-2.10-py2.py3-none-any.whl b97d804b1e9b523befed77c48dacec60e6dcb0b5391d57af6a65a312a90648c0
pypi incremental 16.10.1 incremental-16.10.1-py2.py3-none-any.whl cc00a35f9e9621ddec0a5e7d17271f3f26244873c4aec67eda06f2db8302e04b
pypi setuptools 44.0.0 setuptools-44.0.0-py2.py3-none-any.whl 180081a244d0888b0065e18206950d603f6550721bd6f8c0a10221ed467dd78e
pypi six 1.16.0 six-1.16.0-py2.py3-none-any.whl 8abb2f1d86890a2dfb989f9a77cfcfd3e47c2a354b01111771326f8aa26e0254
pypi txaio 2.1.0 txaio-2.1.0.tar.gz b94e3dbc83760b68955160fc61a2c34e2798f7a90c41672560f40dfd2946a864
pypi zope.interface 4.6.0 zope.interface-4.6.0.tar.gz 1b3d0dcabc7c90b470e59e38a9acaa361be43b3a6ea644c0063951964717f0e5
E="$B/env"; rm -rf "${E:?}"; mkdir -p "$E/site" "$E/src" "$E/suite" "$E/empty"
tar -xjf "$B/dl/pypy.tar.bz2" -C "$E"; mv "$E"/pypy2.7* "$E/pypy"
cd "$E/empty"
for w in "$B"/dl/*.whl; do "$E/pypy/bin/pypy" -E -s -c "import sys,zipfile; zipfile.ZipFile(sys.argv[1]).extractall(sys.argv[2])" "$w" "$E/site"; done
tar -xjf "$B/dl/Twisted-19.10.0.tar.bz2" -C "$E/src"
for t in MarkupSafe-1.1.1 autobahn-0.10.9 txaio-2.1.0 zope.interface-4.6.0; do tar -xzf "$B/dl/$t.tar.gz" -C "$E/src"; done
cp -r "$E/src/autobahn-0.10.9/autobahn" "$E/src/txaio-2.1.0/txaio" "$E/src/Twisted-19.10.0/src/twisted" "$E/src/MarkupSafe-1.1.1/src/markupsafe" "$E/src/zope.interface-4.6.0/src/zope" "$E/site/"
touch "$E/site/zope/__init__.py"
tar -xzf "$B/dl/suite.tar.gz" --strip-components=1 -C "$E/suite"
# Two local changes, both for TLS and WAMP parts that are not run: there is no OpenSSL or unittest2 here.
sed -i 's/^from twisted\.internet import reactor, ssl\r\?$/from twisted.internet import reactor\nssl = type("ssl", (), {"ClientContextFactory": staticmethod(lambda: None)})  # ws only/' "$E/suite/autobahntestsuite/autobahntestsuite/fuzzing.py"
grep -q '^ssl = type' "$E/suite/autobahntestsuite/autobahntestsuite/fuzzing.py"
echo "from unittest import *" > "$E/site/unittest2.py"
printf 'from autobahntestsuite.wstest import run\nrun()\n' > "$E/wstest.py"
cat > "$E/count.py" <<'PY'
# The cases the suite itself defines for a spec, before anything runs.
import sys, json
from autobahntestsuite.case import Cases, CaseCategories, CaseSubCategories, CaseSetname, CaseBasename
from autobahntestsuite.caseset import CaseSet
spec = json.load(open(sys.argv[1]))
print(len(CaseSet(CaseSetname, CaseBasename, Cases, CaseCategories, CaseSubCategories).parseSpecCases(spec)))
PY
env -i PATH=/usr/bin:/bin HOME="$E/empty" PYTHONPATH="$E/site:$E/suite/autobahntestsuite" "$E/pypy/bin/pypy" -s "$E/wstest.py" --autobahnversion
