#!/bin/sh
# Regenerates packages/contacts/src/gen/macos.gen.ts from Contacts' Objective-C headers.
# Usage: sh bindgen/darwin/gen-objc.sh [<directory to write to instead of the package>]
set -eu
here=$(cd "$(dirname "$0")" && pwd); pkg=$(cd "$here/../.." && pwd)
lith=${LITH:-$(node "$pkg/../../tools/lib/native-lith.mjs")}
"$lith" bindgen objc Contacts --ffi --platform macos \
  --roots CNContactStore,CNContact,CNMutableContact,CNSaveRequest,CNContainer,CNPhoneNumber,CNLabeledValue \
  --members CNContactStore=init,authorizationStatusForEntityType,requestAccessForEntityTypeCompletionHandler,unifiedContactsMatchingPredicateKeysToFetchError,unifiedContactWithIdentifierKeysToFetchError,containersMatchingPredicateError,executeSaveRequestError \
  --members CNContact=identifier,givenName,middleName,familyName,organizationName,phoneNumbers,emailAddresses,predicateForContactsInContainerWithIdentifier \
  --members CNMutableContact=init,givenName,middleName,familyName,phoneNumbers,emailAddresses,identifier \
  --members CNSaveRequest=init,addContactToContainerWithIdentifier,updateContact,deleteContact \
  --members CNContainer=identifier \
  --members CNPhoneNumber=phoneNumberWithStringValue,stringValue \
  --members CNLabeledValue=label,value,labeledValueWithLabelValue,labeledValueBySettingValue \
  --package -o "${1:-$pkg}" --name macos.gen.ts
