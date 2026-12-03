/** Address beside a QR code. Bookends fall back to the domain to keep PDF words whole. */
export function displayQrAddress(raw, domainOnOverflow = false) {
  const url = String(raw ?? '').trim().replace(/^http:\/\//i, 'https://');
  const compact = displayWebAddress(url, 64);
  if (!domainOnOverflow || compact === displayWebAddress(url)) return compact;
  return url.match(/^https?:\/\/(?:[^/?#\s]*@)?([^/?#\s]+)/i)?.[1].replace(/^www\./i, '') ?? compact;
}

// For a written address only. The original URL still supplies the href, QR code and clipboard.
export function displayWebAddress(raw, maxLength = Infinity) {
  const address = String(raw ?? '').trim();
  if (/^mailto:[^\s]+$/i.test(address)) return address.slice(7);
  if (/\s/u.test(address) || !/^(?:https?:\/\/|\/\/|[\p{L}\p{N}.-]+\.[\p{L}\p{N}-]+(?=[:/?#]|$))/iu.test(address)) return address;
  const parts = address.match(/^([^?#]+)([?#].*)?$/);
  if (!parts) return address;
  const [, path, suffix] = parts;
  const written = path.replace(/^https:\/\//i, '').replace(/^\/\//, '');
  const label = suffix ? written + suffix : written.replace(/\/$/, '');
  if (label.length <= maxLength || maxLength < 4) return label;
  const characters = [...label];
  if (characters.length <= maxLength) return label;
  const left = Math.ceil((maxLength - 1) * 0.65);
  const right = maxLength - 1 - left;
  return characters.slice(0, left).join('') + '…' + characters.slice(-right).join('');
}
