# Mi Finanzas

Aplicación web adaptable (React + TypeScript + Vite) para registrar ingresos y gastos personales y compartidos.

## Estado de esta primera entrega

Incluye:
- Registro e inicio de sesión con Supabase Auth.
- Perfil personal asociado a cada cuenta.
- Creación de un espacio compartido de dos integrantes mediante código.
- Ingresos y gastos personales o compartidos.
- Resumen de ingresos, gastos y balance.
- Historial de movimientos y filtros por ámbito.
- Políticas RLS para separar los datos personales y permitir acceso a movimientos compartidos.

Todavía no incluye sincronización offline, presupuestos, tarjetas, deudas, metas, recordatorios ni despliegue. Esos módulos se desarrollan en las siguientes etapas.

## Requisitos

- Node.js 20 o superior recomendado.
- Proyecto de Supabase.

## Configuración

1. Creá un proyecto en https://supabase.com.
2. En el panel de Supabase, abrí **SQL Editor** y ejecutá todo el contenido de `supabase/schema.sql`.
3. En **Project Settings > API**, copiá Project URL y la clave pública `anon` (o publishable).
4. Copiá `.env.example` a `.env` y completá:

```env
VITE_SUPABASE_URL=https://TU-PROYECTO.supabase.co
VITE_SUPABASE_ANON_KEY=TU_CLAVE_PUBLICA
```

5. Instalá dependencias y ejecutá:

```bash
npm install
npm run dev
```

6. Abrí la URL local que indique Vite.

## Crear el espacio para la pareja

1. La primera persona crea una cuenta, inicia sesión y entra a **Espacio compartido**.
2. Crea el espacio (por ejemplo, "Finanzas de casa") y copia el código.
3. La segunda persona crea su propia cuenta en la misma aplicación.
4. Entra a **Espacio compartido**, pega el código y se une.
5. Ambos pueden registrar movimientos compartidos. Los movimientos personales permanecen privados.

## Seguridad

- La aplicación utiliza únicamente la clave pública de Supabase en el navegador.
- Las políticas RLS de PostgreSQL controlan el acceso a los datos.
- Nunca publiques `service_role` ni secretos de servidor en el frontend.
- El código de invitación debe compartirse solo con la persona que querés incorporar.

## Desarrollo futuro

1. Validar autenticación, permisos y movimientos con dos cuentas reales.
2. Completar edición y eliminación de movimientos.
3. Añadir presupuestos, tarjetas, deudas y metas.
4. Añadir gráficos e informes mensuales.
5. Añadir PWA, caché y cola offline con sincronización segura.
6. Publicar en Cloudflare Pages.
