# PUBLICAR.md — cómo se hace un release de OpenCode Infinite

Guía completa del proceso que funciona. Todo lo de aquí se ha ejecutado y verificado
contra el proyecto `88367491` (`jekooo/opencode-infinite`) en GitLab. Los valores de
ejemplo son los del release **2.60.22 / desktop 2.2.23**.

---

## 0. Reglas de versionado

| Archivo | Qué versión lleva | Cuándo sube |
| --- | --- | --- |
| `OpenCode Infinite.bat` | `2.60.NN` (línea `REM  OpenCode launcher (v2.60.NN)`, `$LangVer`, `call :log "start v…"`, menús) | Solo si cambia la lógica del lanzador |
| `opencode-infinite.sh` | `linux-0.4.N` (`VERSION=` en la línea 5) | Solo si cambia el script Linux |
| `opencode-app/packages/desktop/package.json` | `2.2.NN` | Cada build del desktop |
| `opencode-app/packages/desktop/resources/opencode-cli.version` | `0.0.0-prod-…` | Solo si se reconstruye el CLI del fork (no se toca en un release normal) |

Regla de oro: **una sola versión por encima de la publicada**, no tres intermedias.
Si el repo está en `2.60.21` / `2.2.22`, el siguiente release es `2.60.22` / `2.2.23`.

El `.bat` se mantiene **ASCII puro y CRLF**. No se admiten acentos ni UTF-8: el
lanzador los rompe al parsear.

---

## 1. Comprobaciones antes de construir

```powershell
# el .bat sigue siendo ASCII + CRLF y todas las etiquetas existen
python - <<'PY'
import io, re
raw = io.open(r'C:\Users\Jeko\Documents\opencodeinfinite\OpenCode Infinite.bat','rb').read()
t = raw.decode('ascii')
print('ascii', all(c < 128 for c in raw), 'crlf', raw.count(b'\r\n') == raw.count(b'\n'))
labels = {l.strip()[1:].split()[0].lower() for l in t.split('\n') if l.strip().startswith(':') and len(l.strip()) > 1}
calls = {m.group(1).lower() for m in re.finditer(r'(?:call|goto)\s+:(\w+)', t)}
print('missing labels', sorted(c for c in calls if c not in labels and c != 'eof'))
PY

# sintaxis del script Linux
bash -n opencodeinfinite.sh

# typecheck y tests del desktop
cd opencode-app\packages\app;      bun run typecheck
cd ..\desktop;                     bun run typecheck
bun test .\src\main\infinite
bun test .\src\main\service   # database-recovery, stale-processes, cli-source
```

Si algo falla, no se publica. Los tests de `packages/settings` y
`packages/shell/notifications` tienen un fallo conocido de `jsxDEV` (infra, ajeno a los cambios).

---

## 2. Construir el instalador

El instalador se hace en **dos pasadas**: la primera deja la app empaquetada, la
segunda mete esa app dentro del instalador NSIS.

```bash
cd opencode-app/packages/app
bun run build                                   # renderer + ui

cd ../desktop
export OPENCODE_CHANNEL=prod
bun run build
bun run pack                                    # dist/win-unpacked, SIN instalador

# la segunda pasada borra dist/, así que la app empaquetada se saca antes
rm -rf /c/Users/Jeko/AppData/Local/Temp/oc-packed-app
cp -r dist/win-unpacked /c/Users/Jeko/AppData/Local/Temp/oc-packed-app
OPENCODE_DESKTOP_APP="C:/Users/Jeko/AppData/Local/Temp/oc-packed-app" bun run pack
```

Resultado:

```
dist/opencode-desktop-win-x64.exe     ~287 MB, el instalador
dist/latest.yml                       el feed del updater
```

Notas que duelen si se ignoran:

- Antes de empaquetar, **cierra la app** (`Get-Process OpenCode | Stop-Process -Force`).
  Si está abierta, `rm -rf` falla con `app.asar busy` y el segundo `pack` empaqueta
  dos veces: el instalador sale de ~335 MB en vez de ~287 MB.
- `ELECTRON_RUN_AS_NODE=1` en el entorno hace que Electron arranque como node y salga
  en silencio. Para probar la app: `env -u ELECTRON_RUN_AS_NODE`.

---

## 3. `latest.yml` — el feed del updater

`electron-builder` lo genera en `dist/latest.yml` con el nombre interno:

```yaml
version: 2.2.23
files:
  - url: opencode-desktop-win-x64.exe
    sha512: RfG4Samo…            # sha512 base64 del instalador
    size: 287265394
path: opencode-desktop-win-x64.exe
sha512: RfG4Samo…
releaseDate: '2026-11-22T16:03:29.636Z'
```

Dos cambios obligatorios al publicarlo:

1. **`url` y `path` deben decir `OpenCode-Infinite-Desktop.exe`.** La app busca el
   archivo por ese nombre en el release; con el nombre interno el update da 404.
2. **El `sha512` tiene que ser el del instalador que subes.** La app descarga, compara
   y si no coincide rechaza la actualización. Si reconstruyes el instalador, el
   `latest.yml` viejo queda inválido: se regenera en el mismo `pack`.

El nombre final:

```yaml
version: 2.2.23
files:
  - url: OpenCode-Infinite-Desktop.exe
    sha512: …
    size: …
path: OpenCode-Infinite-Desktop.exe
sha512: …
releaseDate: …
```

Comprobación rápida de que el sha512 corresponde:

```powershell
$sha512 = [Convert]::ToBase64String([Security.Cryptography.SHA512]::Create().ComputeHash([IO.File]::ReadAllBytes($exe)))
Select-String -Path dist\latest.yml -SimpleMatch $sha512
```

---

## 4. `SHA256SUMS` — hashes del release

Formato `sha256  ruta` (dos espacios), una línea por archivo, en el orden en que se
publican:

```
f1b6613f55724c9b122e066451474202635c310a68c1502a3dec16352134eab0  OpenCode Infinite.bat
e8eea296ec37d71dc46b876c87cc4f0b2c3233564529f63b11e543efdc3b5cc9  opencode-infinite.sh
c6c1d4cbfef3084ff5353319944511466244ec4826507f0fbf9360549023649a  desktop/OpenCode-Infinite-Desktop.exe
d31419ff1ecdd2d7d8f854e35abe6a6758195ebfa0057e982c8195ee94c71d2a  desktop/latest.yml
```

Generarlo (no a mano):

```python
import hashlib, os, io
stage = 'release-v2.60.22'
files = ['OpenCode Infinite.bat', 'opencode-infinite.sh',
         'desktop/OpenCode-Infinite-Desktop.exe', 'desktop/latest.yml']
rows = []
for rel in files:
    p = os.path.join(stage, rel)
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        for chunk in iter(lambda: f.read(1 << 20), b''):
            h.update(chunk)
    rows.append(f"{h.hexdigest()}  {rel}")
io.open(os.path.join(stage, 'SHA256SUMS'), 'w', encoding='utf-8', newline='\n').write("\n".join(rows) + "\n")
```

Los mismos hashes van al README (sección *Versions and status*): el del instalador en
la línea del release y el del `.bat` en sus notas. `publicar-exe.ps1` **se niega** a
publicar si el README no lleva el hash del instalador.

---

## 5. Carpeta del release

```
release-v2.60.22/
├── OpenCode Infinite.bat
├── opencode-infinite.sh
├── SHA256SUMS
├── notes.md
└── desktop/
    ├── OpenCode-Infinite-Desktop.exe
    └── latest.yml
```

`notes.md` es el texto que se pega en el release y en el body de la API. Estructura
que funciona:

```markdown
# 2.60.22 — desktop 2.2.23

Una frase con lo que arregla o añade.

## Conexión
- punto concreto, con nombres de archivo y números

## Fallos que se corrigen
- síntoma exacto → causa → arreglo

## Interfaz
- …

## Artifacts
| file | size | SHA-256 |
| --- | --- | --- |
| `OpenCode Infinite.bat` | — | `…` |
| `opencode-infinite.sh` | — | `…` |
| `desktop/OpenCode-Infinite-Desktop.exe` | 287 265 394 B | `…` |

## Verificado
- typecheck, tests que pasan, pruebas hechas a mano
```

Reglas de redacción que ya se aplicaron: describir el síntoma tal y como lo ve el
usuario, luego la causa real, luego el arreglo. Nada de "varios arreglos" ni de
promesas sin número.

---

## 6. Commit

```bash
git -C <clone> add -A
git -C <clone> -c user.name="jeko" -c user.email="eldecox11@gmail.com" \
  commit -m "2.60.22: ..." -m "Detalle en una línea."
```

- Autor **siempre** `jeko <eldecox11@gmail.com>`.
- El mensaje **no lleva atribución**: nada de `Co-authored-by`, `Generated with`,
  `claude`, `assistant`. Un grep del mensaje antes de empujar:

```bash
git -C <clone> log -1 --pretty=%B | grep -Ei "claude|co-authored|generated with" && echo "QUITA ESO"
```

- El tag se crea sobre ese commit: `git tag -a v2.60.22 -m "2.60.22"`.

### Push con token

El token del proyecto es `project_88367491_bot_…` (variable `GITLAB_TOKEN`). Se manda
como header HTTP, nunca en la URL ni en el remoto:

```bash
b64=$(printf 'oauth2:%s' "$GITLAB_TOKEN" | base64 -w0)
git -C <clone> -c credential.helper= \
  -c http.extraHeader="Authorization: Basic $b64" push origin main
git -C <clone> -c credential.helper= \
  -c http.extraHeader="Authorization: Basic $b64" push origin v2.60.22
```

`main` está protegida. Si hace falta forzar (history rewritten), primero:

```
PATCH /projects/88367491/protected_branches/main  {"allow_force_push": true}
# … force push …
PATCH /projects/88367491/protected_branches/main  {"allow_force_push": false}
```

---

## 7. Subir el instalador al registry de paquetes

La API de assets del release no acepta 287 MB, así que el `.exe` va al **generic
package registry** y el release recibe un enlace.

```bash
API=https://gitlab.com/api/v4/projects/88367491
VER=2.60.22
NAME=OpenCode-Infinite-Desktop.exe

curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
     --upload-file release-v2.60.22/desktop/$NAME \
     "$API/packages/generic/opencode-infinite-desktop/$VER/$NAME"

# el .bat y el .sh caben en el registry de lanzador
curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
     --upload-file "release-v2.60.22/OpenCode Infinite.bat" \
     "$API/packages/generic/opencode-infinite/$VER/OpenCode%20Infinite.bat"
```

Si el upload se corta, repetirlo: el registry responde `X-Checksum-Sha256`, se compara
con el hash local y si coincide no se vuelve a subir.

---

## 8. Crear el release

Dos pasos: uno mínimo para que el tag exista como release, y un `PUT` con el cuerpo
(la API no acepta el cuerpo completo en el `POST` de creación de forma fiable).

```bash
curl --fail --request POST --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
     --header "Content-Type: application/json" \
     --data '{"tag_name":"v2.60.22","name":"v2.60.22"}' \
     "$API/releases"

python - <<'PY' > body.json
import json
print(json.dumps({"name": "v2.60.22", "description": open('release-v2.60.22/notes.md', encoding='utf-8').read()}))
PY

curl --fail --request PUT --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
     --header "Content-Type: application/json" \
     --data @body.json "$API/releases/v2.60.22"
```

---

## 9. Enlazar los assets (la parte que se rompe fácil)

Un enlace de release necesita `link_type: "package"` **y** `filepath` para producir la
URL bonita `/downloads/<nombre>`. Solo con `direct_asset_path` la API contesta
`Filepath is in an invalid format`.

```bash
# instalador
curl --fail --request POST --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{
    "name": "OpenCode-Infinite-Desktop.exe",
    "url": "'$API'/packages/generic/opencode-infinite-desktop/'$VER'/OpenCode-Infinite-Desktop.exe",
    "link_type": "package",
    "filepath": "/OpenCode-Infinite-Desktop.exe"
  }' "$API/releases/v2.60.22/assets/links"
```

`latest.yml` va como subida normal (multipart a `/uploads`) y luego se enlaza:

```bash
UP=$(curl --fail --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
     --form "file=@release-v2.60.22/desktop/latest.yml" "$API/uploads" \
     | python -c 'import json,sys; print(json.load(sys.stdin)["url"])')

curl --fail --request POST --header "PRIVATE-TOKEN: $GITLAB_TOKEN" \
  --header "Content-Type: application/json" \
  --data '{"name":"latest.yml","url":"https://gitlab.com'$UP'","link_type":"other","filepath":"/latest.yml"}' \
  "$API/releases/v2.60.22/assets/links"
```

Y los del lanzador, igual pero apuntando al registry `opencode-infinite/<ver>/…`.

Las URLs que usa la app son el permalink del último release:

```
https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/OpenCode-Infinite-Desktop.exe
https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/latest.yml
```

Ese permalink es el que está dentro de la app (`app-update.yml`) y el que se anuncia en
el README. Si un release sale sin esos dos enlaces, el botón de actualizar deja de
funcionar hasta el siguiente.

---

## 10. Verificación (siempre, antes de decir "publicado")

```bash
# descarga anónima, sin token
curl -sIL "https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/OpenCode-Infinite-Desktop.exe" \
  | grep -Ei "^(HTTP|content-length|location)"

# el hash descargado tiene que ser el de SHA256SUMS
curl -sL -o /tmp/dl.exe "https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/OpenCode-Infinite-Desktop.exe"
sha256sum /tmp/dl.exe        # comparar con SHA256SUMS

# latest.yml publicado
curl -sL "https://gitlab.com/jekooo/opencode-infinite/-/releases/permalink/latest/downloads/latest.yml"
# → version correcta, url OpenCode-Infinite-Desktop.exe, sha512 del instalador
```

Comprobaciones finales:

- `curl -s "$API/releases/v2.60.22" | python -m json.tool` → el release existe y los
  assets son los esperados.
- El README lleva el hash del instalador publicado.
- En una instalación limpia: se instala, arranca, `main.log` dice
  `origin: 'staged'`, `version: '2.3.2'`, servicio `ready`, y un prompt real contesta.

---

## 11. Errores que ya han pasado y su arreglo

| Síntoma | Causa | Arreglo |
| --- | --- | --- |
| `Filepath is in an invalid format` | falta `filepath` o está mal formado | usar `/Nombre.exe` como `filepath` y `link_type: "package"` |
| El update da 404 | `latest.yml` con `url: opencode-desktop-win-x64.exe` | renombrar a `OpenCode-Infinite-Desktop.exe` antes de subir |
| El update descarga y rechaza la instalación | `sha512` del `latest.yml` no es el del `.exe` subido | regenerar el `latest.yml` en el mismo `pack` |
| Instalador de ~335 MB | la app estaba abierta y el `pack` empaquetó dos veces | cerrar la app antes de la segunda pasada |
| `app.asar … Device or resource busy` | la app está corriendo desde esa carpeta | cerrarla, borrar `oc-packed-app`, repetir |
| Force push rechazado | `main` protegida | `PATCH allow_force_push:true`, empujar, restaurar a `false` |
| Commit con autor raro | falta `-c user.name/-c user.email` | repetir el commit con autor `jeko` |
| El release sale con autor "Claude" | el token es de un bot del proyecto | es solo el campo autor del release; los commits y tags van como `jeko` |
| Assets existen pero el permalink da 404 | enlaces sin `filepath` | repetir el `POST` de links con `filepath` |

---

## 12. Checklist final

1. [ ] Versiones subidas una sola vez respecto al repo (`2.60.22` / `2.2.23`).
2. [ ] `.bat` ASCII + CRLF, etiquetas resueltas; `bash -n` limpio.
3. [ ] Typecheck de `app`, `desktop`, `session-ui`; tests de `infinite` y `service`.
4. [ ] Instalador construido con las dos pasadas y **app cerrada**.
5. [ ] `latest.yml` con `OpenCode-Infinite-Desktop.exe` y el sha512 correcto.
6. [ ] `SHA256SUMS` generado desde los archivos de la carpeta del release.
7. [ ] README con el hash del instalador.
8. [ ] `notes.md` con el mismo contenido que el cuerpo del release.
9. [ ] Commit con autor `jeko`, sin atribución.
10. [ ] Tag `v2.60.22` empujado.
11. [ ] Instalador en el registry (reintentar si se corta).
12. [ ] Release creado (`POST` mínimo + `PUT` con el cuerpo).
13. [ ] Links con `filepath`: instalador, `latest.yml`, `.bat`, `.sh`.
14. [ ] Descarga anónima verificada y hash comparado.
15. [ ] Instalación limpia probada con un prompt real.
