import React from 'react';

/* Firma de la plataforma: Naamá funciona con moed, el software de Instituto Lael.
   Va chica y en el color del texto que la rodea, para que nunca compita con la marca de Naamá. */
const HechoConMoed = ({ className = '' }) => (
  <span className={`hecho-con-moed ${className}`}>
    <svg viewBox="-12 -80 212 92" aria-hidden="true" focusable="false">
      <path
        d="M0 0 V-38 A30 30 0 0 1 60 -38 V0 M60 -38 A30 30 0 0 1 120 -38 L120 -34 A34 34 0 1 0 188 -34 A34 34 0 1 0 120 -34"
        fill="none" stroke="currentColor" strokeWidth="22" strokeLinecap="round" strokeLinejoin="round"
      />
    </svg>
    hecho con moed
  </span>
);

export default HechoConMoed;
