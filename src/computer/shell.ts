// A value put in a command run on the cloud computer. A file's name or a link can come from anyone (an email's
// sender, a web page), and a shell runs what it finds in them: "$(…)" inside double quotes, or a quote that closes
// early inside single ones. Every value from outside goes in through `shq`.

/** `s` as one shell word, whatever it holds: in single quotes, each ' inside written as '\'' . */
export const shq = (s: string) => `'${s.replace(/'/g, `'\\''`)}'`
