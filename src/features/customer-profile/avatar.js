import { profileSchema, profileFields } from "@/shared/http/self-service";
import { apiError } from "@/shared/http/errors";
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
  if (blob.size > 2097152) return false;
  const signature = new Uint8Array(await blob.slice(0, 3).arrayBuffer());
  if (signature[0] !== 255 || signature[1] !== 216 || signature[2] !== 255)
    return false;
  const tail = new Uint8Array(await blob.slice(-2).arrayBuffer());
  if (tail[0] !== 255 || tail[1] !== 217) return false;
  const image = await createImageBitmap(blob);
  try {
    return (
      image.width > 0 &&
      image.height > 0 &&
      image.width <= 1024 &&
      image.height <= 1024
    );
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
  let profile = empty;
  let revision;
  const publishProfile = (next) => {
    profile = next;
    listeners.forEach((listener) => listener());
  };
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
    publishProfile({ ...profile, loading: true, error: undefined });
    try {
      const result = await session.authorizedRequest(
        { path: "/customers/me", replay: "safe-read" },
        signal,
      );
      if (signal.aborted) return;
      if (result.status !== 200) {
        const error = result.error ?? apiError("INVALID_RESPONSE");
        if ([401, 403, 404].includes(error.status)) {
          publish(empty);
          revision = undefined;
        }
        publishProfile({ error: { ...error, retryAt: result.retryAt } });
        return;
      }
      const parsed = profileSchema.safeParse(result.data);
      const { profilePhoto: Photo, ...rest } = result.data ?? {};
      const fields = profileFields.safeParse(rest);
      const data = fields.success ? fields.data : null;
      const metadata = parsed.success ? parsed.data.profilePhoto : null;
      const view = {
        data,
        photo: metadata && {
          available: metadata.available,
          updatedAt: metadata.updatedAt,
        },
        ...(!data && { error: apiError("INVALID_RESPONSE") }),
      };
      publishProfile(view);
      const label = labelFor(result.data);
      const same =
        metadata?.available &&
        revision === metadata.updatedAt &&
        presentation.url;
      publish({
        ...(label && { label }),
        ...(same && { url: presentation.url }),
      });
      if (same) return data;
      const photo = Photo;
      const path =
        photo?.available === true ? profilePhotoPath(photo.url) : null;
      if (!path || (data && !metadata)) return data;
      const jpeg = await session.authorizedRequest(
        { path, responseMedia: "jpeg" },
        signal,
      );
      if (
        signal.aborted ||
        jpeg.status !== 200 ||
        !(await decode(jpeg.data)) ||
        signal.aborted
      ) {
        if (!signal.aborted) publishProfile({ ...view, photoError: true });
        return data;
      }
      revision = metadata?.updatedAt;
      publish({ label, url: urls.createObjectURL(jpeg.data) });
      return data;
    } catch {
      if (!signal.aborted)
        publishProfile(
          profile.data
            ? { ...profile, photoError: true }
            : { error: apiError("INVALID_RESPONSE") },
        );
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
    revision = undefined;
    publishProfile(empty);
    if (scope) void load(scope);
  }

  const unsubscribe = store.subscribe(update);
  update();
  return {
    get: () => presentation,
    getProfile: () => profile,
    refresh() {
      if (!scope || profile.error?.retryAt > Date.now()) return;
      scope.controller.abort();
      scope = { id: scope.id, controller: new AbortController() };
      return load(scope);
    },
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
      publishProfile(empty);
      listeners.clear();
    },
  };
}
