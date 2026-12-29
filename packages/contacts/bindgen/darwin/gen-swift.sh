#!/bin/sh
# Regenerates packages/contacts/src/gen/macos.gen.ts, its Swift glue and the lith-native.json row. On a Mac, from the
# package directory: sh bindgen/darwin/gen-swift.sh (needs swift-synthesize-interface, in the command line tools).
set -eu
lith=${LITH:-$(node ../../tools/lib/native-lith.mjs)}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT
xcrun swift-synthesize-interface -include-submodules -print-fully-qualified-types -module-name Contacts \
  -target arm64-apple-macosx14.0 -sdk "$(xcrun --show-sdk-path)" -o "$work/Contacts.swiftinterface"
"$lith" bindgen swift "$work/Contacts.swiftinterface" --platform macos --module Contacts \
  --init CNContactStore --init CNMutableContact --init CNSaveRequest --mutable CNContact --no-batch --package -o . \
  --members-file bindgen/darwin/contacts.members --swift-out src/gen/swift --roots CNContactStore,CNContact,CNMutableContact,CNSaveRequest,CNContainer,CNPhoneNumber,Lith_Mutable_CNContact
