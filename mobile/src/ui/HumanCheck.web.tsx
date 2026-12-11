// In a browser, where the app is only run to look at a screen while developing it, there is no check to hold.
export interface HumanCheck { token: string | undefined; reset: () => void; view: React.ReactNode }
export const useHumanCheck = (_needed: boolean): HumanCheck => ({ token: '', reset: () => undefined, view: null })
