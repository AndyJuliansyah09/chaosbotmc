'use strict';

window.decorateViewerPlayer = (THREE, mesh, entity) => {
  if (!mesh.userData.nameTag) {
    const canvas = document.createElement('canvas');
    const ctx = canvas.getContext('2d');
    const font = 'bold 22px sans-serif';
    ctx.font = font;
    canvas.width = Math.ceil(ctx.measureText(entity.username).width) + 16;
    canvas.height = 32;
    ctx.fillStyle = 'rgba(15,22,20,.82)';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.font = font;
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(entity.username, canvas.width / 2, canvas.height / 2);
    const tag = new THREE.Sprite(new THREE.SpriteMaterial({ map: new THREE.CanvasTexture(canvas) }));
    tag.scale.set(canvas.width / 120, canvas.height / 120, 1);
    tag.position.y = (entity.height || 1.8) + .35;
    mesh.userData.nameTag = true;
    mesh.add(tag);
  }
  if (!entity.skin || mesh.userData.requestedSkin === entity.skin) return;
  mesh.userData.requestedSkin = entity.skin;
  new THREE.TextureLoader().load(entity.skin, texture => {
    if (!mesh.parent || mesh.userData.requestedSkin !== entity.skin) { texture.dispose(); return; }
    texture.minFilter = texture.magFilter = THREE.NearestFilter;
    const skin = window.buildViewerSkin(THREE, texture, entity.slim);
    window.disposeViewerSkin(mesh);
    for (const child of mesh.children.filter(child => child.isSkinnedMesh)) {
      mesh.remove(child);
      child.geometry.dispose();
      child.material.map?.dispose();
      child.material.dispose();
    }
    mesh.add(skin);
    mesh.userData.renderedSkin = { skin, texture };
  }, undefined, () => {});

};

window.disposeViewerSkin = (mesh) => {
  const rendered = mesh?.userData.renderedSkin;
  if (!rendered) return;
  mesh.userData.renderedSkin = null;
  mesh.remove(rendered.skin);
  const materials = new Set();
  for (const child of rendered.skin.children) {
    child.geometry.dispose();
    materials.add(child.material);
  }
  for (const material of materials) material.dispose();
  rendered.texture.dispose();
};

window.attachViewerCamera = (THREE, socket, viewer) => {
  const target = new THREE.Vector3();
  let initialized = false;
  let eyeHeight = viewer.playerHeight;
  let corrected = false;
  let previous = 0;
  socket.on('position', data => {
    if (Number.isFinite(data.eyeHeight)) eyeHeight = data.eyeHeight;
    corrected = Boolean(data.corrected);
  });
  viewer.setFirstPersonCamera = (position, yaw, pitch) => {
    if (position) {
      target.set(position.x, position.y + eyeHeight, position.z);
      if (corrected || !initialized || viewer.camera.position.distanceToSquared(target) > 16) viewer.camera.position.copy(target);
      initialized = true;
    }
    viewer.camera.rotation.set(pitch, yaw, 0, 'ZYX');
  };
  return (now, aim) => {
    const elapsed = Math.min(100, now - previous);
    previous = now;
    if (initialized) viewer.camera.position.lerp(target, 1 - Math.exp(-elapsed / 40));
    if (aim) viewer.camera.rotation.set(aim.pitch, aim.yaw, 0, 'ZYX');
  };
};

window.attachViewerChests = (THREE, socket, viewer) => {
  const world = new Map();
  const materials = new Map();
  const positionKey = ({ x, y, z }) => [x, y, z].join(',');
  const chunkKey = (x, z) => [Math.floor(x / 16) * 16, Math.floor(z / 16) * 16].join(',');
  const yaw = { north: Math.PI, south: 0, west: -Math.PI / 2, east: Math.PI / 2 };

  function unload(x, z) {
    const key = chunkKey(x, z);
    const entries = world.get(key);
    if (!entries) return;
    for (const mesh of entries.values()) remove(mesh);
    world.delete(key);
  }

  function remove(mesh) {
    if (!mesh) return;
    viewer.scene.remove(mesh);
    for (const part of mesh.children) part.geometry.dispose();
  }

  const innerFace = new THREE.MeshBasicMaterial({ visible: false });
  function faceMaterials(kind, part, half) {
    const key = [viewer.version, kind, part, half || 'single'].join('/');
    if (materials.has(key)) return materials.get(key);
    const width = half ? 15 : 14;
    const height = part === 'lid' ? 5 : 10;
    const y = part === 'lid' ? 0 : 19;
    const depth = 14;
    const squares = [
      [0, y + depth, depth, height],
      [depth + width, y + depth, depth, height],
      [depth, y, width, depth],
      [depth + width, y, width, depth],
      [depth, y + depth, width, height],
      [2 * depth + width, y + depth, width, height],
    ];
    const internal = half === 'left' ? 1 : half === 'right' ? 0 : -1;
    const faces = squares.map((_, i) => i === internal ? innerFace : new THREE.MeshBasicMaterial({ color: 0xa66e39 }));
    materials.set(key, faces);
    const image = new Image();
    image.onload = () => squares.forEach(([x,y,w,h], i) => {
      if (i === internal) return;
      const canvas = document.createElement('canvas');
      canvas.width = w; canvas.height = h;
      canvas.getContext('2d').drawImage(image, x, y, w, h, 0, 0, w, h);
      const texture = new THREE.CanvasTexture(canvas);
      texture.magFilter = texture.minFilter = THREE.NearestFilter;
      faces[i].map = texture;
      faces[i].color.setHex(0xffffff);
      faces[i].needsUpdate = true;
    });
    const textureName = kind + (half ? '_' + half : '');
    image.src = 'textures/' + viewer.version + '/entity/chest/' + textureName + '.png';
    return faces;
  }

  function update({ pos, kind, facing, half }) {
    const key = chunkKey(pos.x, pos.z);
    const entries = world.get(key);
    if (!entries) return;
    const id = positionKey(pos);
    remove(entries.get(id));
    entries.delete(id);
    if (!kind) return;
    const pair = half === 'left' || half === 'right';
    const chest = new THREE.Group();
    for (const [part, height, center] of [['base', 10, 5], ['lid', 4, 12]]) {
      const box = new THREE.Mesh(
        new THREE.BoxGeometry((pair ? 15 : 14) / 16, height / 16, 14 / 16),
        faceMaterials(kind, part, pair ? half : null),
      );
      box.position.set(pair ? (half === 'left' ? -1 : 1) / 32 : 0, center / 16, 0);
      chest.add(box);
    }
    if (!pair || half === 'left') {
      const latch = new THREE.Mesh(new THREE.BoxGeometry(2/16, 4/16, 1/16), latchMaterial);
      latch.position.set(pair ? -.5 : 0, 10/16, 7.5/16);
      chest.add(latch);
    }
    chest.position.set(pos.x + .5, pos.y, pos.z + .5);
    chest.rotation.y = yaw[facing] || 0;
    entries.set(id, chest);
    viewer.scene.add(chest);
  }

  const latchMaterial = new THREE.MeshBasicMaterial({ color: 0xb5a78c });
  socket.on('viewer:chests', ({ x, z, entries }) => {
    unload(x, z);
    world.set(chunkKey(x, z), new Map());
    for (const entry of entries) update(entry);
  });
  socket.on('viewer:chest', update);
  socket.on('unloadChunk', ({ x, z }) => unload(x, z));
};
