/*
 * スクリプトから import する .module.css の型。キーは CSS に書いたクラス名、値は build が付けたクラス名。
 * プラグインの tsconfig の include に足す。アプリ本体は vite/client が同じ宣言を持つので、本体の tsconfig からは外している。
 */
declare module '*.module.css' {
  const classes: { readonly [name: string]: string }
  export default classes
}
