'use strict';

(() => {
  const radians = Math.PI / 180;
  const vectors = value => Array.isArray(value) ? value : [value?.x, value?.y, value?.z, value?.w];
  const vector = (value, size, fallback) => {
    const values = vectors(value).slice(0, size);
    return values.length === size && values.every(Number.isFinite) ? values : fallback;
  };

  function faceUV(geometry, face, rectangle, rotation = 0) {
    const [u1, v1, u2, v2] = rectangle;
    const points = [[u1, v1], [u2, v1], [u2, v2], [u1, v2]];
    const offset = rotation / 90;
    const uv = geometry.attributes.uv;
    [0, 1, 3, 2].forEach((corner, index) => {
      const [u, v] = points[(corner + offset) % 4];
      uv.setXY(face * 4 + index, u, 1 - v);
    });
  }

  function boxFaces(from, to) {
    const [x1, y1, z1] = from;
    const [x2, y2, z2] = to;
    return [
      [16-z2,16-y2,16-z1,16-y1], [z1,16-y2,z2,16-y1],
      [x1,z1,x2,z2], [x1,16-z2,x2,16-z1],
      [x1,16-y2,x2,16-y1], [16-x2,16-y2,16-x1,16-y1],
    ];
  }

  window.attachViewerModels = (THREE, socket, viewer) => {
    const assets = new Map();
    const active = new Map();
    const loader = new THREE.TextureLoader();
    const hidden = new THREE.MeshBasicMaterial({ visible: false });

    socket.on('viewer:model', ({ id, parts, textures, transforms }) => {
      if (assets.has(id)) return;
      const materials = textures.map(url => {
        const map = loader.load(url);
        map.magFilter = map.minFilter = THREE.NearestFilter;
        return new THREE.MeshLambertMaterial({ map, alphaTest: .1, side: THREE.DoubleSide });
      });
      const template = new THREE.Group();
      for (const { from, to, faces, rotation } of parts) {
        const geometry = new THREE.BoxGeometry(...to.map((n, i) => (n - from[i]) / 16));
        const center = new THREE.Vector3(...to.map((n, i) => (n + from[i] - 16) / 32));
        const defaults = boxFaces(from, to);
        faces.forEach((face, i) => {
          if (face) faceUV(geometry, i, (face.uv || defaults[i]).map(value => value / 16), face.rotation);
        });
        const mesh = new THREE.Mesh(geometry, faces.map(face => face ? materials[face.texture] : hidden));
        if (rotation) {
          const pivot = new THREE.Group();
          pivot.position.set(...rotation.origin.map(value => (value - 8) / 16));
          pivot.rotation[rotation.axis] = rotation.angle * radians;
          if (rotation.rescale) {
            const factor = 1 / Math.max(.3, Math.cos(pivot.rotation[rotation.axis]));
            for (const axis of ['x', 'y', 'z']) if (axis !== rotation.axis) pivot.scale[axis] = factor;
          }
          mesh.position.copy(center.sub(pivot.position));
          pivot.add(mesh);
          template.add(pivot);
        } else {
          mesh.position.copy(center);
          template.add(mesh);
        }
      }
      assets.set(id, { template, transforms });
    });

    function apply(data) {
      const base = viewer.entities.entities[data.id];
      if (!base) return;
      const previous = active.get(data.id);
      previous?.parent?.remove(previous);
      for (const child of base.children) {
        if (!child.isSprite) child.visible = !data.hideBody;
      }
      if (!data.models.length) { active.delete(data.id); return; }
      const group = new THREE.Group();
      group.scale.setScalar(data.size || 1);
      base.add(group);
      active.set(data.id, group);
      for (const { id, slot } of data.models) {
        const asset = assets.get(id);
        if (!asset) continue;
        const anchor = new THREE.Group();
        const transform = new THREE.Group();
        const pose = asset.transforms[slot];
        if (pose) {
          transform.position.set(...pose.translation.map(value => value / 16));
          transform.rotation.set(...pose.rotation.map(value => value * radians), 'XYZ');
          transform.scale.set(...pose.scale);
        }
        transform.add(asset.template.clone(true));
        anchor.add(transform);
        if (data.display) {
          anchor.position.set(...vector(data.display.translation, 3, [0, 0, 0]));
          anchor.quaternion.set(...vector(data.display.left, 4, [0, 0, 0, 1])).normalize();
          const skew = new THREE.Group();
          skew.scale.set(...vector(data.display.scale, 3, [1, 1, 1]));
          const right = new THREE.Group();
          right.quaternion.set(...vector(data.display.right, 4, [0, 0, 0, 1])).normalize();
          anchor.remove(transform);
          anchor.add(skew);
          skew.add(right);
          right.add(transform);
        } else if (slot === 'head') {
          anchor.position.y = data.hideBody ? 1.44 : 1.645;
          anchor.rotation.set(...vector(data.head, 3, [0, 0, 0]).map(value => value * radians));
        } else {
          const left = slot === 'thirdperson_lefthand';
          anchor.position.set(left ? -.38 : .38, 1.02, -.06);
          anchor.rotation.set(...vector(left ? data.leftArm : data.rightArm, 3, [0, 0, 0]).map(value => value * radians));
        }
        group.add(anchor);
      }
    }

    socket.on('viewer:appearance', apply);
    socket.on('entity', data => {
      if (!data.delete) return;
      const previous = active.get(data.id);
      previous?.parent?.remove(previous);
      active.delete(data.id);
    });
  };

  window.buildViewerSkin = (THREE, texture, slim) => {
    const size = texture.image.width || 64;
    const legacy = texture.image.height * 2 === size;
    const group = new THREE.Group();
    const base = new THREE.MeshLambertMaterial({ map: texture, alphaTest: .1 });
    const layer = new THREE.MeshLambertMaterial({ map: texture, alphaTest: .1 });
    const arm = slim && !legacy ? 3 : 4;
    const segments = [
      { size:[8,8,8], at:[0,28,0], uv:[0,0], overlay:[32,0], inflate:.5 },
      { size:[8,12,4], at:[0,18,0], uv:[16,16], overlay:[16,32] },
      { size:[arm,12,4], at:[(8+arm)/2,18,0], uv:[40,16], overlay:[40,32] },
      { size:[arm,12,4], at:[-(8+arm)/2,18,0], uv:legacy ? [40,16] : [32,48], overlay:[48,48], flip:legacy },
      { size:[4,12,4], at:[2,6,0], uv:[0,16], overlay:[0,32] },
      { size:[4,12,4], at:[-2,6,0], uv:legacy ? [0,16] : [16,48], overlay:[0,48], flip:legacy },
    ];

    for (const segment of segments) {
      const [width,height,depth] = segment.size;
      const makePart = (uv, inflate, mirror, material) => {
        const geometry = new THREE.BoxGeometry(...segment.size.map(n => (n + inflate * 2) / 16));
        const [u,v] = uv;
        const faces = [
          [u,v+depth,u+depth,v+depth+height],
          [u+depth+width,v+depth,u+2*depth+width,v+depth+height],
          [u+depth,v,u+depth+width,v+depth],
          [u+depth+width,v,u+depth+2*width,v+depth],
          [u+2*depth+width,v+depth,u+2*depth+2*width,v+depth+height],
          [u+depth,v+depth,u+depth+width,v+depth+height],
        ];
        faces.forEach(([u1,v1,u2,v2], face) => {
          faceUV(geometry, face, [(mirror ? u2 : u1) / 64, v1 / (legacy ? 32 : 64),
            (mirror ? u1 : u2) / 64, v2 / (legacy ? 32 : 64)]);
        });
        const mesh = new THREE.Mesh(geometry, material);
        mesh.position.set(...segment.at.map(n => n / 16));
        group.add(mesh);
      };
      makePart(segment.uv, 0, segment.flip, base);
      if (!legacy || segment.overlay[1] === 0) makePart(segment.overlay, segment.inflate || .25, false, layer);
    }
    return group;
  };
})();
