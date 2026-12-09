'use strict';

function profileSkin(player) {
  const url = player?.skinData?.url;
  const match = typeof url === 'string' && /^https?:\/\/textures\.minecraft\.net\/texture\/([a-f0-9]{32,128})$/i.exec(url);
  return match ? 'https://textures.minecraft.net/texture/' + match[1] : null;
}

module.exports = { profileSkin };
