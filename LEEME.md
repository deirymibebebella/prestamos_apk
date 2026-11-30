# Mis Préstamos: aplicación Android

Control de préstamos informales a rédito (diario, semanal, quincenal o mensual). Los datos se guardan en el teléfono (SQLite) y se respaldan automáticamente en Google Sheets.

## 1. Obtener el APK

### Opción A: GitHub compila el APK (gratis, sin instalar nada)
1. Cree una cuenta en https://github.com (si no tiene una).
2. Pulse **New repository**, póngale el nombre `mis-prestamos` y créelo (puede ser **Private**).
3. En el repositorio, pulse **uploading an existing file**. Arrastre **todo el contenido** de la carpeta `PrestamosApp` (incluida la carpeta oculta `.github`) y pulse **Commit changes**.
   - Si su computadora oculta la carpeta `.github`: en GitHub use **Add file → Create new file**, escriba como nombre `.github/workflows/build-apk.yml` y pegue el contenido de ese archivo.
4. Abra la pestaña **Actions**. En unos 5 minutos la compilación aparecerá con ✅.
5. Abra la pestaña **Releases** (a la derecha, en la página principal del repositorio) y descargue **MisPrestamos.apk**.

### Opción B: Android Studio
Abra la carpeta `PrestamosApp` en Android Studio → **Build → Build App Bundle(s) / APK(s) → Build APK(s)**.

### Instalar en el teléfono
Copie el APK al teléfono (por WhatsApp, Drive o cable) y ábralo. Si Android lo pide, permita **"Instalar apps de origen desconocido"** para esa aplicación. Si aparece un aviso de Play Protect, pulse **Instalar de todos modos**. El aviso sale porque la app no viene de Play Store.

## 2. Conectar la hoja de Google Sheets (respaldo)
1. Cree una hoja nueva en Google Sheets, o abra la que ya usa la app en otro teléfono.
2. **Extensiones → Apps Script**. Borre lo que haya, pegue el contenido de `google-sheets/Codigo.gs` y guarde.
3. **Implementar → Nueva implementación** → tipo **Aplicación web**
   - Ejecutar como: **Yo**
   - Quién tiene acceso: **Cualquier persona**
4. Autorice los permisos. Google mostrará "Google no ha verificado esta app": pulse **Configuración avanzada → Ir a…**. Es su propio script.
5. Copie la **URL de la aplicación web** (termina en `/exec`) y péguela en la app la primera vez que la abra.

Si la hoja ya tiene datos de la app, se importan y la app sigue llevando esas cuentas. Si está vacía, se prepara para el respaldo.

**Seguridad:** quien tenga esa URL puede leer y escribir en la hoja, así que no la comparta. Para más protección, escriba una clave en `CLAVE` dentro del script (vuelva a implementarlo) y ponga la misma clave en la app.

## 3. Cómo calcula la app

La tasa siempre es **mensual**. Por cada período se cobra:

| Frecuencia | Rédito por período |
|---|---|
| Diario | tasa ÷ 30 |
| Semanal | tasa ÷ 4 |
| Quincenal | tasa ÷ 2 |
| Mensual | tasa |

- **Solo rédito + abonos:** en cada período el cliente paga el rédito sobre el capital que debe. Cuando abona a capital, los réditos siguientes bajan. El préstamo queda saldado al pagar todo el capital y los réditos.
- **Cuota fija:** interés total = monto × tasa × meses del plazo. Cuota = (monto + interés) ÷ número de cuotas.
- La **mora** se registra aparte, como ganancia, y no reduce la deuda.

Ejemplo: RD$10,000 al 10% mensual con pago semanal da un rédito de RD$250 cada semana.

## 4. Qué se guarda en la hoja
- **Clientes**, **Prestamos** y **Pagos**: los registros completos. Cada uno tiene un `id`, y la app los actualiza; no crea filas duplicadas.
- **Resumen**: tabla fácil de leer con el saldo, lo atrasado y el próximo pago de cada préstamo. Se reescribe en cada respaldo.

No edite a mano las pestañas Clientes, Prestamos y Pagos. Si necesita corregir algo, hágalo en la app.

Sin internet, la app funciona igual. Los cambios quedan en cola ("N por respaldar") y se envían solos cuando vuelve la conexión.

En **Ajustes** también encontrará:
- **Respaldar ahora**
- **Reescribir la hoja con todos los datos**
- **Restaurar desde la hoja**: sirve, por ejemplo, para pasar los datos a un teléfono nuevo.
