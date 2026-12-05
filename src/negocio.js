// Configuración del negocio: lo único que cambia de un cliente de moed a otro.
// La plataforma (web + portal) lee de aquí el equipo, la dueña, las palabras del rubro
// y qué módulos están prendidos. Para un negocio nuevo se copia este archivo y se cambian
// los datos; el resto del código queda igual. Los datos de contacto siguen en src/data/site.js.

/** Palabras que cambian según el rubro (un kine dice «paciente», no «clienta»). */
export const PALABRAS_POR_RUBRO = {
  salon: { clienta: 'clienta', clientas: 'Clientas', especialista: 'especialista', local: 'salón' },
  barberia: { clienta: 'cliente', clientas: 'Clientes', especialista: 'barbero', local: 'barbería' },
  kine: { clienta: 'paciente', clientas: 'Pacientes', especialista: 'profesional', local: 'consulta' },
  estetica: { clienta: 'clienta', clientas: 'Clientas', especialista: 'especialista', local: 'centro' },
};

export const NEGOCIO = {
  id: 'naama',
  rubro: 'salon',
  // Quien recibe la diferencia de las inyecciones de capital y ve la plata junto a Administración.
  duena: { nombre: 'Vivy' },
  // Equipo tal como aparece en la columna «Profesional» de la planilla.
  // `activa: false` = ya no atiende: no sale para anotar servicios nuevos, pero se respetan sus registros antiguos.
  equipo: [
    { id: 'VIVY - MASOTERAPEUTA', corto: 'Vivy', alias: ['vivy', 'viviana'], comision: 0.5 },
    { id: 'GABY - MANICURISTA', corto: 'Gaby', alias: ['gaby', 'gabriela'], comision: 0.5 },
    { id: 'VALERIA - ESTILISTA', corto: 'Valeria', alias: ['valeria', 'vale'], comision: 0.4 },
    { id: 'KATA - MANICURISTA', corto: 'Kata', alias: ['kata', 'katalina', 'catalina'], comision: 0.4 },
    { id: 'ALLISON - MAQUILLAJE', corto: 'Allison', alias: ['allison', 'ali'], comision: 0.6 },
    { id: 'MICHELLE - PODOLOGA', corto: 'Michelle', alias: ['michelle'], comision: 0.5, activa: false },
    { id: 'LEAH - MANICURISTA', corto: 'Leah', alias: ['leah'], comision: 0.5, activa: false },
    { id: 'SALÓN', corto: 'Salón (producto)', alias: [], comision: 0 },
  ],
  // Módulos del portal que este negocio no usa (ids de MODULOS en src/portal/permisos.js).
  modulosApagados: [],
};

/** Palabra del rubro del negocio: palabra('clienta') → «clienta» en un salón, «paciente» en un kine. */
export const palabra = (clave) => (PALABRAS_POR_RUBRO[NEGOCIO.rubro] ?? PALABRAS_POR_RUBRO.salon)[clave] ?? clave;
