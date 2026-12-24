// The request as an email, for sites whose form cannot be used. Off until SEND_EMAIL is "on".
const ASK = {
  delete: 'Please delete the personal information you hold about this person, stop publishing the listing, and do not sell or share it.',
  opt_out: 'Please stop publishing this person’s listing, opt them out of the sale and sharing of their personal information, and delete what you hold about them.',
}
export const canEmail = (ctx, script) => Boolean(ctx.config.sendEmail && ctx.sendEmail && ctx.config.mailDomain && script.body.email)

export function letter({ r, person, who, script, listing, now, mailDomain }) {
  const known = [`Name: ${who.fullName}`, `Location: ${who.city}, ${who.state}`, listing?.url && `Listing: ${listing.url}`]
  return {
    from: `${r.id}@${mailDomain}`, to: script.body.email, subject: 'Privacy request: remove a personal listing',
    text: `Hello,

We are writing for ${who.fullName}, who has authorized us to make this request.

${ASK[script.body.asks]}

${known.filter(Boolean).join('\n')}

On ${person.permitted_at.slice(0, 10)} they agreed to this statement: “${person.permission}”

If you cannot do part of this, please say which part and why. Please use these details only to handle this request, and reply to this address when it is done.

Request ${r.id}, sent ${now.slice(0, 10)}
`,
  }
}
