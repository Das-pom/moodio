interface QRLoginModalProps {
  show: boolean;
  qrImg: string;
  qrStatus: 'idle' | 'loading' | 'waiting' | 'scanned' | 'expired' | 'success';
  onClose: () => void;
  onRefresh: () => void;
}

export function QRLoginModal({ show, qrImg, qrStatus, onClose, onRefresh }: QRLoginModalProps) {
  if (!show) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-neutral-950 border border-white/15 rounded-2xl p-6 w-[300px] flex flex-col items-center gap-4" onClick={(event) => event.stopPropagation()}>
        <span className="font-pixel text-white text-[10px] tracking-wider">SCAN TO LOGIN</span>
        <div className="w-44 h-44 bg-white rounded-xl p-2 flex items-center justify-center">
          {qrStatus === 'loading' ? (
            <span className="font-dot text-black/40 text-xs">Loading...</span>
          ) : qrImg ? (
            <img src={qrImg} alt="QR Code" className="w-full h-full" />
          ) : (
            <span className="font-dot text-black/40 text-xs">No QR</span>
          )}
        </div>
        <div className="flex flex-col items-center gap-1.5">
          {qrStatus === 'waiting' && <span className="font-dot text-white/60 text-xs">打开网易云APP扫码</span>}
          {qrStatus === 'scanned' && <span className="font-dot text-white text-xs animate-pulse">请在手机上确认登录</span>}
          {qrStatus === 'expired' && (
            <button onClick={onRefresh} className="font-dot text-xs text-white/60 hover:text-white transition-all underline">
              二维码已过期，点击刷新
            </button>
          )}
          {qrStatus === 'success' && <span className="font-dot text-white text-xs">登录成功 ✓</span>}
        </div>
        <button onClick={onClose} className="font-dot text-white/30 hover:text-white/60 text-xs transition-all">关闭</button>
      </div>
    </div>
  );
}
