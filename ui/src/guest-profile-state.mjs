export function supportsVenusGuest(system) {
  return system === "debian-13";
}

export function clearUnsupportedVenus(options, system) {
  if (options?.gpu_backend !== "venus" || supportsVenusGuest(system)) return options;
  const next = { ...options };
  delete next.gpu_backend;
  return next;
}
