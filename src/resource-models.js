'use strict';

const sides = ['east', 'west', 'up', 'down', 'south', 'north'];
const slots = ['none', 'thirdperson_lefthand', 'thirdperson_righthand', 'firstperson_lefthand',
  'firstperson_righthand', 'head', 'gui', 'ground', 'fixed'];
const numbers = (value, length, limit) => Array.isArray(value) && value.length === length &&
  value.every(number => Number.isFinite(number) && Math.abs(number) <= limit);

function createItemModel(elements, display, textureUrl) {
  const textures = [];
  const textureIds = new Map();
  const parts = [];
  const transforms = {};
  for (const slot of slots) {
    const raw = display[slot];
    if (!raw || typeof raw !== 'object') continue;
    transforms[slot] = {
      rotation: numbers(raw.rotation, 3, 360) ? raw.rotation : [0, 0, 0],
      translation: numbers(raw.translation, 3, 80) ? raw.translation : [0, 0, 0],
      scale: numbers(raw.scale, 3, 16) ? raw.scale : [1, 1, 1],
    };
  }
  for (const { from, to, faces, rotation } of elements.slice(0, 128).filter(Boolean)) {
    if (!numbers(from, 3, 64) || !numbers(to, 3, 64) || !faces) continue;
    const mapped = sides.map((side) => {
      const face = faces[side];
      if (!face || typeof face.texture !== 'string') return null;
      if (!textureIds.has(face.texture)) {
        const url = textures.length < 8 ? textureUrl(face.texture) : null;
        textureIds.set(face.texture, url ? textures.push(url) - 1 : null);
      }
      const texture = textureIds.get(face.texture);
      if (texture == null) return null;
      return {
        texture, uv: numbers(face.uv, 4, 64) ? face.uv : null,
        rotation: [90, 180, 270].includes(face.rotation) ? face.rotation : 0,
      };
    });
    if (!mapped.some(Boolean)) continue;
    const rotate = rotation && ['x', 'y', 'z'].includes(rotation.axis) && numbers(rotation.origin, 3, 64) &&
      numbers([rotation.angle], 1, 90) ? {
        axis: rotation.axis, origin: rotation.origin, angle: rotation.angle, rescale: rotation.rescale === true,
      } : null;
    parts.push({ from, to, faces: mapped, rotation: rotate });
  }
  return parts.length ? { parts, textures, transforms } : null;
}

module.exports = { createItemModel, slots };
