// 设备标签打印（S4）：后端返回带内联二维码的 HTML，新窗口打开后自动调起打印
export function openLabelWindow(html: string) {
  const win = window.open('', '_blank', 'width=800,height=600');
  if (!win) {
    // 浏览器拦截弹窗时改为下载 HTML
    const url = URL.createObjectURL(new Blob([html], { type: 'text/html' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = '设备标签.html';
    a.click();
    URL.revokeObjectURL(url);
    return;
  }
  win.document.open();
  win.document.write(html);
  win.document.close();
}
