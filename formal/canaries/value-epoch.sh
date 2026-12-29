# Sourced from the formal gate after the cold build. Test the actual
# transition and lookup, with the same concrete controls before and after.
value_epoch() {
  local id=$1 file=$2 control=$3
  local src="LithFormal/$file.lean" mutant="$tmp/$id.lean"
  cat "$src" "$control" >"$mutant"
  lake env lean -DwarningAsError=true "$mutant"
  node canaries/mutate.mjs "$id" "$tmp"
  local line
  line=$(grep -n '^#guard$' "$mutant" | tail -1 | cut -d: -f1)
  reject "$id" "$id.lean:$line:0: error: Expression" 'did not evaluate to `true`' \
    lake env lean "$mutant"
  grep -Eq "$id.lean:[0-9]+:[0-9]+: error: unsolved goals" "$tmp/reject.log" || {
    cat "$tmp/reject.log"; echo "missing $id proof failure"; exit 1;
  }
}
value_epoch ext EngineValueOpt/BitAndOptRules canaries/StaticKey.lean
value_epoch meta EngineHotReload/HotAdmit canaries/Epoch.lean
