#!/data/data/com.termux/files/usr/bin/bash
# (shebang absoluto: o Termux não tem /usr/bin/env)
# Compila o APK do motoboy SEM Gradle e SEM Android SDK, usando
# kotlinc + R8 (r8.jar) + aapt2 + zipalign + apksigner — mesma receita
# do ~/ai-studio/build.sh. A toolchain é reaproveitada de ~/ai-studio/toolchain.
#
# Uso:
#   BOLOS_APK_KEYPASS='...' ./build.sh
#   VERSION_CODE=2 VERSION_NAME=1.1.0 ./build.sh
#
# A senha da keystore ~/.bolos-motoboy.jks (criada na 1ª vez, modo 600) NUNCA
# fica no script nem no repositório: vem de BOLOS_APK_KEYPASS ou é pedida
# interativamente. Guarde um backup da keystore — sem ela só reinstala
# apagando o app antigo.
set -Eeuo pipefail

ROOT="$(cd -- "$(dirname -- "${BASH_SOURCE[0]}")" && pwd)"
TOOL="${BOLOS_TOOLS:-$HOME/ai-studio/toolchain}"
BUILD="$HOME/tmp/bolos-motoboy-build"
OUTDIR="$ROOT/../app"
KEYSTORE="$HOME/.bolos-motoboy.jks"
KS_ALIAS="bolosmotoboy"
API_LEVEL=29
TARGET_SDK=36
VERSION_CODE="${VERSION_CODE:-1}"
VERSION_NAME="${VERSION_NAME:-1.0.0}"
OUT="$OUTDIR/motoboy.apk"

info() { printf '\n==> %s\n' "$*"; }
fail() { printf '\nERRO: %s\n' "$*" >&2; exit 1; }

command -v kotlinc >/dev/null || fail "kotlinc não encontrado (pkg install kotlin)"
command -v aapt2 >/dev/null || fail "aapt2 não encontrado"
command -v apksigner >/dev/null || fail "apksigner não encontrado"
command -v zipalign >/dev/null || fail "zipalign não encontrado"
command -v keytool >/dev/null || fail "keytool não encontrado"
[[ -f "$TOOL/android.jar" ]] || fail "falta $TOOL/android.jar (ajuste BOLOS_TOOLS)"
[[ -f "$TOOL/r8.jar" ]] || fail "falta $TOOL/r8.jar"
[[ -f "$TOOL/kotlin-stdlib.jar" ]] || fail "falta $TOOL/kotlin-stdlib.jar"

# ---------- senha da keystore (nunca no script) ----------
KEYPASS="${BOLOS_APK_KEYPASS:-}"
if [[ -z "$KEYPASS" ]]; then
  if [[ -f "$KEYSTORE" ]]; then
    read -rsp "Senha da keystore $KEYSTORE: " KEYPASS; echo
  else
    read -rsp "Senha nova para a keystore $KEYSTORE: " KEYPASS; echo
    read -rsp "Repita a senha: " KEYPASS2; echo
    [[ "$KEYPASS" == "$KEYPASS2" ]] || fail "as senhas não conferem"
    unset KEYPASS2
  fi
fi

mkdir -p "$BUILD" "$OUTDIR"
cd "$BUILD"
rm -rf classes gen res.zip app-unsigned.apk app-with-dex.apk app-aligned.apk classes.dex dex-out

# ---------- 1. keystore (uma vez) ----------
if [[ ! -f "$KEYSTORE" ]]; then
  info "Gerando keystore de assinatura em $KEYSTORE"
  keytool -genkeypair -keystore "$KEYSTORE" -storepass "$KEYPASS" -keypass "$KEYPASS" \
    -alias "$KS_ALIAS" -keyalg RSA -keysize 2048 -validity 10000 \
    -dname "CN=Motoboy Bolos,O=Delicias do Aleff,C=BR" >/dev/null
  chmod 600 "$KEYSTORE"
fi

# ---------- 2. recursos ----------
info "Compilando recursos (aapt2)"
aapt2 compile --dir "$ROOT/res" -o "$BUILD/res.zip"

info "Linkando APK base (aapt2 link)"
aapt2 link -o "$BUILD/app-unsigned.apk" \
  -I "$TOOL/android.jar" \
  --manifest "$ROOT/AndroidManifest.xml" \
  --min-sdk-version "$API_LEVEL" \
  --target-sdk-version "$TARGET_SDK" \
  --version-code "$VERSION_CODE" \
  --version-name "$VERSION_NAME" \
  --java "$BUILD/gen" \
  "$BUILD/res.zip"

# ---------- 3. BuildConfig ----------
info "Gerando BuildConfig ($VERSION_NAME / code $VERSION_CODE)"
cat > "$ROOT/java/br/com/bolos/motoboy/BuildConfig.kt" <<EOF
package br.com.bolos.motoboy

/** GERADO por build.sh — não edite à mão. */
object BuildConfig {
    const val VERSION_NAME = "$VERSION_NAME"
    const val VERSION_CODE = $VERSION_CODE
}
EOF

# ---------- 4. Kotlin ----------
info "Compilando R.java (recursos)"
mkdir -p classes
javac -classpath "$TOOL/android.jar" -d "$BUILD/classes" \
  $(find "$BUILD/gen" -name '*.java') || fail "javac falhou no R.java"

info "Compilando Kotlin"
kotlinc -nowarn -jvm-target 17 -classpath "$TOOL/android.jar:$BUILD/classes" \
  "$ROOT/java" -d "$BUILD/classes" 2>&1 | grep -v "Jansi" || true
[[ -d "$BUILD/classes/br/com/bolos/motoboy" ]] || fail "kotlinc não gerou as classes"

# ---------- 5. dex ----------
info "Gerando classes.dex (R8 shrink + D8)"
DEXOUT="$BUILD/dex-out"
rm -rf "$DEXOUT" && mkdir -p "$DEXOUT"
cat > "$BUILD/proguard-rules.pro" <<'PRO'
-keep public class br.com.bolos.motoboy.MainActivity { *; }
-keep public class br.com.bolos.motoboy.CourierService { *; }
-keep public class br.com.bolos.motoboy.BootReceiver { *; }
-keep class br.com.bolos.motoboy.MainActivity$Bridge { *; }
-keep class br.com.bolos.motoboy.BuildConfig { *; }
-keep class br.com.bolos.motoboy.R { *; }
-keep class br.com.bolos.motoboy.R$* { *; }
-keepattributes *Annotation*
-dontwarn org.jetbrains.annotations.**
-dontwarn kotlin.**
PRO
java -cp "$TOOL/r8.jar" com.android.tools.r8.R8 \
  --release --min-api "$API_LEVEL" \
  --lib "$TOOL/android.jar" \
  --pg-conf "$BUILD/proguard-rules.pro" \
  --output "$DEXOUT" \
  $(find "$BUILD/classes" -name '*.class') "$TOOL/kotlin-stdlib.jar"
[[ -f "$DEXOUT/classes2.dex" ]] && fail "dex passou de 64K métodos (multidex)"
mv "$DEXOUT/classes.dex" "$BUILD/classes.dex"
rm -rf "$DEXOUT"

# ---------- 6. empacotar ----------
info "Empacotando APK"
python3 - "$BUILD" <<'PY'
import os, sys, zipfile
b = sys.argv[1]
src = os.path.join(b, "app-unsigned.apk")
dst = os.path.join(b, "app-with-dex.apk")
with zipfile.ZipFile(src) as zin, zipfile.ZipFile(dst, "w") as zout:
    for item in zin.infolist():
        zout.writestr(item, zin.read(item.filename))
    zout.write(os.path.join(b, "classes.dex"), "classes.dex", compress_type=zipfile.ZIP_DEFLATED)
PY

zipalign -f -p 4 "$BUILD/app-with-dex.apk" "$BUILD/app-aligned.apk"

# ---------- 7. assinar ----------
info "Assinando (v2)"
rm -f "$OUT"
apksigner sign --ks "$KEYSTORE" --ks-pass "pass:$KEYPASS" --key-pass "pass:$KEYPASS" \
  --min-sdk-version "$API_LEVEL" \
  --v1-signing-enabled false --v2-signing-enabled true --v3-signing-enabled false \
  --out "$OUT" "$BUILD/app-aligned.apk"

# ---------- 8. version.json ----------
info "Gerando version.json"
python3 - "$OUT" "$VERSION_NAME" "$VERSION_CODE" <<'PY'
import hashlib, json, os, sys, time
apk, ver, code = sys.argv[1], sys.argv[2], int(sys.argv[3])
with open(apk, "rb") as f:
    h = hashlib.sha256(f.read()).hexdigest()
meta = {"version": ver, "code": code,
        "builtAt": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
        "sha256": h, "size": os.path.getsize(apk)}
with open(os.path.join(os.path.dirname(apk), "version.json"), "w") as f:
    json.dump(meta, f, indent=1)
print(json.dumps(meta))
PY

info "Verificando"
apksigner verify --verbose "$OUT" | sed -n '1,8p'
aapt2 dump badging "$OUT" 2>/dev/null | sed -n '1,6p'

DL="$HOME/storage/downloads"
if [[ -d "$DL" ]]; then
  cp -f "$OUT" "$DL/motoboy.apk"
  info "APK copiado para $DL/motoboy.apk"
fi

ls -lh "$OUT"
