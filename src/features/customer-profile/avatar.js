import { profilePhotoPath } from "@/shared/http/paths";

const empty = Object.freeze({});
const labelFor = (data) => {
  const privateLabels = [data?.email, data?.userId]
    .filter((value) => typeof value === "string")
    .map((value) => value.trim().toLowerCase());
  for (const label of [data?.nickname, data?.fullName]) {
    if (
      typeof label === "string" &&
      label.trim() &&
      label.length <= 150 &&
      !/[@\p{Cc}]/u.test(label) &&
      !privateLabels.includes(label.trim().toLowerCase())
    )
      return label.trim();
  }
};

export async function decodeJpeg(blob) {
  const signature = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  if (signature[0] !== 255 || signature[1] !== 216 || signature[2] !== 255)
    return false;
  const image = await createImageBitmap(blob);
  try {
    return image.width > 0 && image.height > 0;
  } finally {
    image.close();
  }
}

export function createCustomerAvatar({
  store,
  session,
  urls = URL,
  decode = decodeJpeg,
}) {
  let scope;
  let presentation = empty;
  const listeners = new Set();

  function publish(value) {
    if (presentation.url && presentation.url !== value.url)
      urls.revokeObjectURL(presentation.url);
    if (presentation === value) return;
    presentation = value;
    listeners.forEach((listener) => listener());
  }

  async function load(active) {
    const signal = active.controller.signal;
    try {
      const result = await session.authorizedRequest(
        { path: "/customers/me", replay: "safe-read" },
        signal,
      );
      if (signal.aborted || result.status !== 200) return;
      const label = labelFor(result.data);
      if (label) publish({ label });
      const photo = result.data?.profilePhoto;
      const path =
        photo?.available === true ? profilePhotoPath(photo.url) : null;
      if (!path) return;
      const jpeg = await session.authorizedRequest(
        { path, responseMedia: "jpeg" },
        signal,
      );
      if (
        signal.aborted ||
        jpeg.status !== 200 ||
        !(await decode(jpeg.data)) ||
        signal.aborted
      )
        return;
      publish({ label, url: urls.createObjectURL(jpeg.data) });
    } catch {
      // A missing or malformed photo leaves the label or generic icon available.
    }
  }

  function update() {
    const auth = store.getState().auth;
    const id =
      auth.status === "verified" && auth.identity.role === "CUSTOMER"
        ? auth.identity.userId
        : undefined;
    if (id === scope?.id) return;
    scope?.controller.abort();
    scope = id ? { id, controller: new AbortController() } : undefined;
    publish(empty);
    if (scope) void load(scope);
  }

  const unsubscribe = store.subscribe(update);
  update();
  return {
    get: () => presentation,
    subscribe(listener) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    discard(url) {
      if (presentation.url === url) publish({ label: presentation.label });
    },
    dispose() {
      unsubscribe();
      scope?.controller.abort();
      scope = undefined;
      publish(empty);
      listeners.clear();
    },
  };
}
