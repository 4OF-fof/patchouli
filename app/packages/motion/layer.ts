import styles from './layer.module.css'

/**
 * 最前面の層（dialog・popover）に出すものの出し入れの型。組み合わせて class に付ける。
 * ブラウザが閉じる popover（外側を押したときなど）にも閉じる動きを付けられるよう、CSS の transition で動かす。
 * ずれは出すとき `--rise`、閉じるときその半分。長さは出すとき `--dur`、閉じるとき `--dur-out`。
 */
export const layer = {
  /** 層の要素（dialog・popover）。開け閉めでフェードし、閉じる動きのあいだ表示を残して押せなくする */
  root: styles.root,
  /** root と一緒に付ける幕。すぐ下の枠を、縮み（`--scale-in`）を付けて動かす */
  scrim: styles.scrim,
  /** 下からせり上げる。root と同じ要素か、幕のすぐ下の枠に付ける */
  rise: styles.rise,
  /** 上から下ろす。root と同じ要素か、幕のすぐ下の枠に付ける */
  drop: styles.drop,
  /** root と一緒に付け、transform-origin の位置から広げる。閉じるときはそこへ縮める */
  grow: styles.grow,
  /** root と一緒に付け、小さく頻繁に出すもの（ツールチップ・メニュー）を出し入れとも `--dur-fast` で動かす */
  quick: styles.quick,
}
