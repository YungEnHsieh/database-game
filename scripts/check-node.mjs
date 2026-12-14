// 檢查 Node 版本：伺服器與報告腳本用到 node:sqlite 等 Node 24 的內建功能。
// 這個檔案本身只用舊版 Node 也能跑的語法，好讓版本不對時印出清楚的訊息。
const REQUIRED = 24;
const major = Number(process.versions.node.split('.')[0]);
if (major < REQUIRED) {
  console.error(`
  需要 Node ${REQUIRED} 以上，目前是 v${process.versions.node}。
  （伺服器用到 Node 內建的 node:sqlite，舊版沒有。）

  在 repo 根目錄執行：
      ./scripts/setup.sh
  它會用 nvm 安裝 Node ${REQUIRED} 並裝好套件；完成後依它印出的指示啟動。
`);
  process.exit(1);
}
