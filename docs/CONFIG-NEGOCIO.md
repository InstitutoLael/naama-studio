# Configuración por negocio (moed)

Todo lo que cambia de un negocio a otro vive en `src/negocio.js`:

- `rubro`: salon, barberia, kine o estetica. Cambia las palabras del portal (clienta → paciente).
- `duena.nombre`: quien recibe la diferencia de las inyecciones y ve la plata junto a Administración.
- `equipo`: cada persona con su id de la planilla, nombre corto, alias y comisión. `activa: false` la saca de la lista para anotar servicios nuevos sin borrar su historial.
- `modulosApagados`: módulos del portal que ese negocio no usa (ids de `MODULOS` en `src/portal/permisos.js`).

Los permisos ya son por rol (`src/portal/permisos.js`): Administración, Dueña, Socia y Equipo, más permisos extra por persona.

Los datos de contacto, horario y dirección siguen en `src/data/site.js`. Próximo paso: mover ahí también el catálogo de servicios y los colores, para que un negocio nuevo sea copiar `negocio.js` + `site.js` + su catálogo.

`tests/negocio.test.mjs` revisa que la configuración esté completa.
