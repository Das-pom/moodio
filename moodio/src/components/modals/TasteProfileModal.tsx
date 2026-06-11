import type { MusicTasteProfile } from '../../services/tasteAnalyzer';

interface TasteProfileModalProps {
  show: boolean;
  onClose: () => void;
  profile: MusicTasteProfile | null;
  isLoading: boolean;
}

export function TasteProfileModal({ show, onClose, profile, isLoading }: TasteProfileModalProps) {
  if (!show) return null;

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/70 backdrop-blur-sm" onClick={onClose}>
      <div className="bg-neutral-950 border border-white/15 rounded-2xl p-5 w-[340px] max-h-[85vh] overflow-y-auto flex flex-col gap-4" onClick={(event) => event.stopPropagation()}>
        <div className="flex items-center justify-between">
          <span className="font-pixel text-white text-[10px] tracking-wider">MD&apos;S TASTE</span>
          <button onClick={onClose} className="text-white/30 hover:text-white/60 transition-all">
            <svg width="16" height="16" viewBox="0 0 16 16" fill="none" stroke="currentColor" strokeWidth="1.5">
              <line x1="3" y1="3" x2="13" y2="13"/><line x1="13" y1="3" x2="3" y2="13"/>
            </svg>
          </button>
        </div>

        {isLoading ? (
          <div className="flex flex-col items-center justify-center py-12 gap-3">
            <div className="w-8 h-8 border-2 border-white/30 border-t-white rounded-full animate-spin" />
            <span className="font-dot text-white/50 text-xs">Analyzing taste...</span>
          </div>
        ) : profile ? (
          <>
            <div className="bg-white/5 rounded-xl p-4 border border-white/10 text-center">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider block mb-2">MUSIC PERSONA</span>
              <span className="font-dot text-white text-sm leading-relaxed">{profile.personality}</span>
            </div>

            <div className="flex flex-wrap gap-2 justify-center">
              {profile.tagCloud.map((tag) => (
                <span key={tag} className="px-3 py-1 rounded-full bg-white/10 border border-white/15 font-dot text-white/70 text-xs">#{tag}</span>
              ))}
            </div>

            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">GENRE MAP</span>
              {profile.genres.map((genre) => (
                <div key={genre.label} className="flex flex-col gap-1">
                  <div className="flex justify-between font-dot text-xs">
                    <span className="text-white/70">{genre.label}</span>
                    <span className="text-white/40">{genre.percentage}%</span>
                  </div>
                  <div className="w-full h-[3px] bg-white/5 rounded-full overflow-hidden">
                    <div className="h-full bg-white/60 rounded-full transition-all duration-500" style={{ width: `${genre.percentage}%` }} />
                  </div>
                </div>
              ))}
            </div>

            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">ERA SPECTRUM</span>
              <div className="flex items-end gap-1 h-16">
                {profile.eras.map((era) => (
                  <div key={era.era} className="flex-1 flex flex-col items-center gap-1">
                    <div className="w-full bg-white/40 rounded-t" style={{ height: `${Math.max(4, era.percentage * 1.5)}px` }} />
                    <span className="font-dot text-white/40 text-[7px]">{era.era.replace('年代', '').replace('前', '<')}</span>
                  </div>
                ))}
              </div>
            </div>

            {profile.moods.length > 0 && (
              <div className="flex flex-col gap-2">
                <span className="font-pixel text-white/40 text-[8px] tracking-wider">MOOD PALETTE</span>
                <div className="flex flex-wrap gap-2">
                  {profile.moods.map((mood) => (
                    <span key={mood.tag} className="px-3 py-1 rounded-full border border-white/20 font-dot text-xs" style={{ opacity: 0.4 + mood.weight * 0.006 }}>
                      {mood.tag}
                      <span className="text-white/30 ml-1">{mood.weight}%</span>
                    </span>
                  ))}
                </div>
              </div>
            )}

            <div className="flex flex-col gap-2">
              <span className="font-pixel text-white/40 text-[8px] tracking-wider">TOP ARTISTS</span>
              {profile.topArtists.slice(0, 5).map((artist, index) => (
                <div key={artist.id} className="flex items-center gap-3 px-2 py-1.5 rounded-md bg-white/5">
                  <span className="font-pixel text-white/20 text-[8px] w-3">{index + 1}</span>
                  <span className="font-dot text-white text-xs flex-1">{artist.name}</span>
                  <span className="font-dot text-white/30 text-[10px]">{artist.songCount}首</span>
                </div>
              ))}
            </div>

            <div className="flex justify-between px-2 pt-1 border-t border-white/5">
              <span className="font-dot text-white/30 text-[10px]">分析了 {profile.totalSongs} 首歌</span>
              <span className="font-dot text-white/30 text-[10px]">{new Date(profile.analyzedAt).toLocaleDateString()}</span>
            </div>
          </>
        ) : (
          <div className="text-center py-8">
            <span className="font-dot text-white/40 text-xs">No taste data yet</span>
          </div>
        )}
      </div>
    </div>
  );
}
