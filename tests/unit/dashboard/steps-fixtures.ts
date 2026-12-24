// The steps a render of a dashboard page reports, looked up by name.
export function stepNamed<S extends { step: string }>(steps: readonly S[], name: string): S {
  const found = steps.find((s) => s.step === name);
  if (!found) throw new Error(`no step "${name}"`);
  return found;
}
