/** aria-pressed などの値。undefined なら属性を付けない。 */
export const ariaBool = (v: boolean | undefined) => (v === undefined ? undefined : v ? 'true' : 'false')
