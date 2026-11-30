import { Play } from 'lucide-react';
import type { DeviceInfo } from '../types';

interface ScreenMirrorHeroCardProps {
  selectedDevice: DeviceInfo | null;
  isConnected: boolean;
  onStartShare: () => void;
}

export function ScreenMirrorHeroCard({
  selectedDevice,
  isConnected,
  onStartShare,
}: ScreenMirrorHeroCardProps) {
  const canStart = Boolean(selectedDevice && isConnected);

  return (
    <section
      aria-label="Screen mirror action"
      className="rounded-[26px] bg-[#D8EEFF] p-3.5 shadow-[0_14px_34px_rgba(43,100,246,0.12)] flex flex-col justify-between"
    >
      {/* Crisp isometric mirror artwork on pastel sky-blue stage */}
      <div className="relative h-36 sm:h-40 flex items-center justify-center overflow-hidden" aria-hidden="true">
        <svg
          width="250"
          height="136"
          viewBox="0 0 250 136"
          fill="none"
          xmlns="http://www.w3.org/2000/svg"
          className="w-full max-w-[240px] h-auto"
        >
          {/* Subtle floating clouds & Wi-Fi arcs */}
          <path
            d="M196 48C191.5 48 188 44.8 188 40.7C188 37.1 190.7 34.1 194.2 33.5C195.6 29.7 199.3 27 203.6 27C209.1 27 213.6 31.3 213.8 36.8C216.8 37.4 219 40 219 43.2C219 46.8 216 49.5 212.3 49.5H196V48Z"
            fill="#ECF7FF"
            stroke="#5194FF"
            strokeWidth="1.6"
          />
          <path
            d="M72 95C78 90 88 90 94 95"
            stroke="#4B8EFF"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M66 89C76 81 90 81 100 89"
            stroke="#6AA5FF"
            strokeWidth="2"
            strokeLinecap="round"
          />
          <path
            d="M60 83C74 72 92 72 106 83"
            stroke="#8CB9FF"
            strokeWidth="1.8"
            strokeLinecap="round"
          />

          {/* Isometric floor shadow */}
          <path d="M52 84L98 62L112 70L66 92L52 84Z" fill="#3B82F6" opacity="0.24" />
          <path d="M108 92L164 66L180 74L124 100L108 92Z" fill="#2563EB" opacity="0.18" />

          {/* Small isometric sender phone */}
          <path d="M54 55L66 49L78 55V83L66 89L54 83V55Z" fill="#FFFFFF" stroke="#3B82F6" strokeWidth="1.8" />
          <path d="M66 49L78 55V83L66 89V49Z" fill="#C7E3FF" />
          <path d="M58 58L64 55V78L58 81V58Z" fill="#5CA4FF" />

          {/* Main isometric display panel */}
          <path
            d="M110 24L138 11C141 9.5 145 11.5 145 15V72C145 75.5 142 79 138 80.8L110 94C106.5 95.6 103 93.4 103 89.6V32.5C103 28.8 106 25.8 110 24Z"
            fill="#FFFFFF"
            stroke="#2B64F6"
            strokeWidth="2"
          />
          <path
            d="M142 30L166 19C169 17.5 172 19.6 172 23V78C172 81.4 169.5 84.6 166 86.2L142 97.5C138.8 99 135.5 96.8 135.5 93.2V38.2C135.5 34.7 138.2 31.7 142 30Z"
            fill="#60A5FA"
            stroke="#2B64F6"
            strokeWidth="2"
          />
          <path
            d="M148 36L166 28V77L148 85V36Z"
            fill="#FFFFFF"
          />

          {/* Tiny geometric accents */}
          <path d="M40 33L45 38M45 33L40 38" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M188 74L194 79M194 74L188 79" stroke="#60A5FA" strokeWidth="1.6" strokeLinecap="round" />
          <path d="M174 96L182 92L190 96L182 100L174 96Z" fill="#FFFFFF" stroke="#4B8EFF" strokeWidth="1.5" />
        </svg>
      </div>

      {/* Vibrant blue gradient bottom action panel */}
      <div className="rounded-[20px] bg-gradient-to-br from-[#5CA4FF] via-[#3F7FFF] to-[#2864F5] p-4 sm:p-5 text-white flex items-center justify-between gap-4 shadow-[0_10px_24px_rgba(40,100,245,0.28)]">
        <div className="min-w-0 flex-1">
          <h2 className="text-[19px] font-bold tracking-tight text-white">
            Screen mirror
          </h2>
          <p className="mt-1 text-[13px] leading-snug text-white/90">
            {canStart && selectedDevice
              ? `Ready to share to ${selectedDevice.name} in real time`
              : !isConnected
              ? 'Connecting to signaling network...'
              : 'Select a device in the list to share your screen in real time'}
          </p>
        </div>

        <button
          type="button"
          disabled={!canStart}
          onClick={onStartShare}
          aria-label="Start screen mirror"
          className={`shrink-0 rounded-[20px] px-2.5 py-2.5 flex flex-col items-center justify-center gap-1.5 transition-all focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white ${
            canStart
              ? 'bg-white/22 hover:bg-white/30 active:scale-[0.97] cursor-pointer'
              : 'bg-white/12 opacity-60 cursor-not-allowed'
          }`}
        >
          <span className="w-11 h-11 rounded-full bg-white text-[#2864F5] shadow-md flex items-center justify-center">
            <Play className="w-4 h-4 fill-current ml-0.5" />
          </span>
          <span className="text-[12px] font-semibold text-white whitespace-nowrap">
            Start
          </span>
        </button>
      </div>
    </section>
  );
}
