// La configuración del negocio es lo único que cambia entre clientes de moed: estas pruebas
// cuidan que un negocio nuevo no quede a medio configurar.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { NEGOCIO, PALABRAS_POR_RUBRO, palabra } from '../src/negocio.js';
import { PROFESIONALES } from '../src/portal/servicios.js';
import { MODULOS } from '../src/portal/permisos.js';

test('el negocio tiene rubro conocido, dueña y equipo', () => {
  assert.ok(PALABRAS_POR_RUBRO[NEGOCIO.rubro], `rubro desconocido: ${NEGOCIO.rubro}`);
  assert.ok(NEGOCIO.duena?.nombre, 'falta el nombre de la dueña');
  assert.ok(NEGOCIO.equipo.length > 0, 'el equipo está vacío');
});

test('cada persona del equipo tiene id único, nombre corto y comisión válida', () => {
  const ids = new Set();
  for (const p of NEGOCIO.equipo) {
    assert.ok(p.id && p.corto, 'falta id o nombre corto');
    assert.ok(!ids.has(p.id), `id repetido: ${p.id}`);
    ids.add(p.id);
    assert.ok(p.comision >= 0 && p.comision <= 1, `comisión fuera de rango: ${p.id}`);
  }
});

test('el portal usa el equipo de la configuración', () => {
  assert.equal(PROFESIONALES, NEGOCIO.equipo);
});

test('los módulos apagados no aparecen en el portal', () => {
  for (const id of NEGOCIO.modulosApagados) assert.ok(!MODULOS.some((m) => m.id === id), `sigue apareciendo ${id}`);
});

test('las palabras cambian según el rubro', () => {
  assert.equal(PALABRAS_POR_RUBRO.kine.clienta, 'paciente');
  assert.equal(typeof palabra('clienta'), 'string');
  assert.equal(palabra('no-existe'), 'no-existe');
});
