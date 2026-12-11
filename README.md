# Mi Finanzas

Aplicación web adaptable (React + TypeScript + Vite) para registrar ingresos y gastos personales y compartidos.

## Funcionalidades

- Registro e inicio de sesión con Supabase Auth y perfil asociado a la cuenta.
- Movimientos personales o compartidos, resumen e informe mensual.
- Cola offline para movimientos pendientes de sincronización.
- Presupuestos, metas de ahorro y deudas.
- Movimientos recurrentes semanales, mensuales o anuales con recordatorios; al confirmar un vencimiento se registra el movimiento y avanza la próxima fecha.
- Espacio compartido para dos integrantes.
- Perfil editable con teléfono y dirección, y recuperación de contraseña por correo.
- Barra lateral plegable para ampliar el espacio de trabajo.
- El propietario puede cambiar el nombre del espacio compartido y eliminarlo solo cuando no contiene datos financieros compartidos.
- Usuarios autenticados pueden crear, editar y eliminar sus propios registros en los módulos disponibles.
- Historial de actividad: registra altas, modificaciones y eliminaciones de datos de la cuenta autenticada.
- Cierre automático tras 10 minutos de sesión, con cuenta regresiva junto al perfil, opción para renovarla y aviso cuando quedan 3 minutos.
- Modo Dev: permite ver el sistema sin sesión Supabase y, después de iniciar sesión, gestionar registros propios.
- Políticas RLS para proteger el acceso a los datos.

## Requisitos

- Node.js 20 o superior recomendado.
- Proyecto de Supabase.

## Configuración

1. Creá un proyecto en https://supabase.com.
2. En el panel de Supabase, abrí **SQL Editor** y ejecutá `supabase/schema.sql` y después `supabase/audit_log.sql`.
3. En **Project Settings > API**, copiá Project URL y la clave pública `anon` (o publishable).
4. Copiá `.env.example` a `.env` y completá:

```env
VITE_SUPABASE_URL=https://TU-PROYECTO.supabase.co
VITE_SUPABASE_ANON_KEY=TU_CLAVE_PUBLICA
VITE_DEV_PASSWORD=MaiMaiDev
```

`VITE_DEV_PASSWORD` solo habilita la interfaz de Modo Dev: no sustituye la autenticación de Supabase. Las variables `VITE_*` se incluyen en el cliente y no deben contener claves privadas. El Modo Dev sin una sesión Supabase real permanece en solo lectura y RLS conserva los permisos de la cuenta autenticada.

5. Instalá dependencias y ejecutá:

```bash
npm install
npm run dev
```

6. Abrí la URL local que indique Vite.

Si el proyecto de Supabase ya estaba configurado, volvé a ejecutar `supabase/schema.sql` y después `supabase/audit_log.sql` para agregar los campos del perfil, las reglas de administración segura del espacio compartido y actualizar la auditoría. En **Authentication > URL Configuration**, permite la URL de tu aplicación local y de producción para que funcionen los enlaces de confirmación y recuperación de contraseña.

### Límite de correos de registro

Supabase aplica límites al envío de correos de confirmación; la aplicación no puede aumentarlos ni saltárselos. Si aparece `email rate limit exceeded`, espera antes de volver a intentarlo o configura un proveedor SMTP propio en la configuración de autenticación del proyecto Supabase. No guardes credenciales SMTP en variables `VITE_*`. Después de un registro que requiere confirmación, el formulario evita volver a enviar el mismo registro durante esa sesión; puedes cambiar a **Iniciar sesión** para entrar cuando confirmes el correo.

## Crear el espacio para la pareja

1. La primera persona crea una cuenta, inicia sesión y entra a **Espacio compartido**.
2. Crea el espacio (por ejemplo, "Finanzas de casa") y copia el código.
3. La segunda persona crea su propia cuenta en la misma aplicación.
4. Entra a **Espacio compartido**, pega el código y se une.
5. Ambos pueden registrar movimientos compartidos. Los movimientos personales permanecen privados.

## Seguridad

- La aplicación utiliza únicamente la clave pública de Supabase en el navegador.
- Las políticas RLS de PostgreSQL controlan el acceso a los datos.
- El historial se escribe mediante triggers de base de datos; cada usuario solo puede consultar sus propias acciones y no puede modificarlas ni borrarlas desde la aplicación.
- El temporizador de 10 minutos cierra la sesión local del navegador; las políticas RLS de Supabase siguen siendo la protección de acceso a los datos.
- El historial no guarda los valores de teléfono ni dirección del perfil.
- El propietario no puede borrar un espacio compartido mientras existan movimientos, cuentas, categorías, presupuestos, metas, tarjetas, deudas o movimientos recurrentes asociados.
- Si ya habías ejecutado `schema.sql`, ejecutá únicamente `supabase/audit_log.sql` para activar el historial.
- Nunca publiques `service_role` ni secretos de servidor en el frontend.
- El código de invitación debe compartirse solo con la persona que querés incorporar.

## Pendiente

- Validar autenticación, confirmación de correo y permisos con cuentas de prueba.
- Completar interfaces para tarjetas y cuentas.
- Revisar despliegue y configuración de la PWA.
