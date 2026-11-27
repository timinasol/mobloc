import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { isOpen } from '../dist/routing/business-hours.js';

const hours = {
  tz: 'America/Sao_Paulo',
  days: { mon: [['08:00', '12:00'], ['13:00', '18:00']], sat: [['08:00', '12:00']] },
  holidays: ['2026-12-25'],
};
// São Paulo = UTC-3 (sem horário de verão)
const at = (iso: string) => new Date(iso);

describe('horário de atendimento', () => {
  it('sem configuração atende sempre', () => {
    assert.equal(isOpen({}), true);
    assert.equal(isOpen(null), true);
  });
  it('respeita o fuso e os intervalos', () => {
    assert.equal(isOpen(hours, at('2026-11-30T11:30:00Z')), true, 'seg 08:30 em SP');
    assert.equal(isOpen(hours, at('2026-11-30T10:59:00Z')), false, 'seg 07:59 em SP');
    assert.equal(isOpen(hours, at('2026-11-30T15:30:00Z')), false, 'seg 12:30, almoço');
    assert.equal(isOpen(hours, at('2026-11-30T20:59:00Z')), true, 'seg 17:59');
    assert.equal(isOpen(hours, at('2026-11-30T21:00:00Z')), false, 'seg 18:00 já fechou');
    assert.equal(isOpen(hours, at('2026-12-01T01:00:00Z')), false, 'seg 22h em SP (terça em UTC)');
    assert.equal(isOpen(hours, at('2026-11-29T13:00:00Z')), false, 'domingo');
    assert.equal(isOpen(hours, at('2026-11-28T13:00:00Z')), true, 'sábado 10h');
  });
  it('feriado fecha o dia todo', () => {
    assert.equal(isOpen({ ...hours, days: { ...hours.days, fri: [['08:00', '18:00']] } }, at('2026-12-25T14:00:00Z')), false);
  });
});
