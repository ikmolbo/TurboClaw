/** Text written as a bullet ("- like this") would be taken for an option, so it loses its dash. */
export const plainText = (arg: string) => arg.replace(/^-\s+/, "");
