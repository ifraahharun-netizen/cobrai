/**
 * Minor units (pence/cents) to major units (pounds/dollars). Always divide:
 * guessing the unit from the size of the number turned £84 into £8,400.
 */
export function minorToMajor(minor: number | null | undefined): number {
    const value = Number(minor ?? 0);
    return Number.isFinite(value) && value > 0 ? value / 100 : 0;
}
