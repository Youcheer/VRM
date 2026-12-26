# VRM Data Safety, Duplicate Fix & Sync Guide

> **Important:** Your original data in Firebase (`vehicale-bcdf7`) was **NOT deleted or altered**. Always take a JSON backup FIRST from **Backup & Restore -> Download Backup JSON** before making any cloud changes.

## 1. Mobile aken add karaddi data duplicate una ai? (Why Duplicates Happened)
- Kalin `app.js` eke `db.collection(table).add(p)` use karala thibbe — hama save ekakatama aluth random ID ekak hadenawa.
- Mobile browser eke double-tap / slow network retry / keyboard Submit deparak fire unoth **ekama data eka deparak save wenawa**.
- **Dan fix kala:**
  1. Strict `isSubmittingForm` lock ekak damma (double submit block).
  2. Modal eka open karaddima **unique deterministic Document ID** ekak generate karala `.doc(id).set(p)` use karanawa — 10 parak Save ebuwath **duplicate wenna ba!**
  3. **Backup & Restore -> Scan Duplicates** button eken danata tiyena exact duplicates preview karala, **Trash Archive** ekata safe widihata move karanna puluwan (oldest original record eka ehemama tiyenawa).

## 2. Data Safety Features (Aluthin Ekathu Kala)
- **Soft-Delete Trash Archive (`deletedRecords`):** Record ekak delete karaddi eka kelinma makila yanne na — kalin `deletedRecords` collection eke safety copy ekak save wenawa. **Backup & Restore -> View Trash Archive** eken one-click restore karanna puluwan.
- **Safe Merge Restore (Default):** Backup JSON ekak restore karaddi danata tiyena data makila yanne na.
- **Auto Pre-Restore Safety Backup:** "Full Replace" mode ekak select karoth, mokakwat delete karanna kalin auto backup JSON ekak download wenawa.
- **Vehicle Profile Safe Upsert:** `saveVehicleInfo()` kalin okkoma delete karala aluthin add kala. Dan ekama document ekata `merge: true` karanawa.
- **Image Size Guard:** `fileToBase64()` podi images upscale karanne na, saha Firestore 1MB limit eka pannahama warning denawa.
- **XSS Escaping:** `escapeHtml()` helper eka user inputs render karaddi use karanawa.

## 3. Web App <-> Android App Safe Sync
- Android app eke currency & mileage dan **`Rs.` / `km`** walata align karala tiyenawa.
- Android app eke top header eke **Cloud Upload icon** eka click kalama `FirestoreSyncClient` haraha local **Fuel Logs** (`expenses` walata `Fuel` category ekata) saha **Service Logs** (`serviceTracker` walata `Completed (Android)` status ekata) sync wenawa.
- **Web App eke kisima data ekak wenas wenne / makila yanne na:**
  - Android writes use deterministic IDs (`android_fuel_<id>`, `android_service_<id>`) with HTTP `PATCH` -> deparak sync kalath duplicate **na**.
  - Android service logs `Completed (Android)` status eken yana nisa Web App eke active service countdown eka break wenne na.
  - Android `Room` DB eke `fallbackToDestructiveMigration()` ain kala (phone eke local data safe).

## 4. Windows eke Android App eka open karanakota
- `vehicle-manager/local.properties` file eke `sdk.dir=/opt/android/sdk` kiyala tiyenne Linux path ekak. Android Studio eken Windows project eka open karaddi automatic update wenawa (or oyage Windows SDK path ekata wenas karanna).

## 5. Next Step: Firebase Authentication Enable Karanna (Highly Recommended)
Danata oya gawa tiyena login eka (plain Firestore `users` table) **break nowenna** ehema thibba. Oya backup ekak gaththata passe:
1. **Backup & Restore -> Download Backup JSON** download karala safe thanaka save karanna.
2. Firebase Console -> **Authentication -> Sign-in method -> Email/Password** enable karanna.
3. Ready unama kiyanna — man `auth.js` eka Firebase Auth walata migrate karala, [firestore.rules](firestore.rules) file eka deploy karanna guide karannam.
