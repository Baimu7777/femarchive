// Only the versioned WebP produced by the signed upload route. No arbitrary
// hosts, transformations, file names, query strings or redirect targets.
export const IMAGE_CDN = 'https://res.cloudinary.com';
const attachment = /^\/([a-zA-Z0-9_-]+)\/image\/upload\/v\d{10}\/comment-attachments\/[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.webp$/;

export function attachmentCloud(path) {
  return typeof path === 'string' && path.length <= 240 ? attachment.exec(path)?.[1] : undefined;
}
