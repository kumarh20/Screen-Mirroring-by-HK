export function ConnectDeviceHeader() {
  return (
    <header className="text-center">
      <h1 className="text-[28px] sm:text-[32px] font-bold tracking-tight text-slate-900">
        Connect Device
      </h1>

      <div className="mt-5 mb-5 flex justify-center" aria-hidden="true">
        <div className="relative flex items-center justify-center w-20 h-20 rounded-[22px] bg-white shadow-[0_6px_24px_rgba(59,130,246,0.12)]">
          <svg
            width="48"
            height="48"
            viewBox="0 0 48 48"
            fill="none"
            xmlns="http://www.w3.org/2000/svg"
          >
            <defs>
              <linearGradient id="connect-grad" x1="6" y1="8" x2="42" y2="40" gradientUnits="userSpaceOnUse">
                <stop stopColor="#3B82F6" />
                <stop offset="1" stopColor="#6366F1" />
              </linearGradient>
            </defs>
            {/* Left Phone */}
            <rect
              x="6"
              y="11"
              width="14"
              height="26"
              rx="3.5"
              stroke="url(#connect-grad)"
              strokeWidth="2.2"
              fill="#EFF6FF"
            />
            <line x1="11" y1="33" x2="15" y2="33" stroke="#3B82F6" strokeWidth="2" strokeLinecap="round" />

            {/* Right Phone */}
            <rect
              x="28"
              y="11"
              width="14"
              height="26"
              rx="3.5"
              stroke="url(#connect-grad)"
              strokeWidth="2.2"
              fill="#EEF2FF"
            />
            <line x1="33" y1="33" x2="37" y2="33" stroke="#6366F1" strokeWidth="2" strokeLinecap="round" />

            {/* Connection Arrow / Wave */}
            <path
              d="M21.5 21.5L26.5 21.5M26.5 21.5L24.5 19.5M26.5 21.5L24.5 23.5"
              stroke="#3B82F6"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
            <path
              d="M26.5 27L21.5 27M21.5 27L23.5 25M21.5 27L23.5 29"
              stroke="#6366F1"
              strokeWidth="2"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </div>
      </div>

      <h2 className="text-[19px] font-semibold text-[#3B82F6]">
        Select Your Device
      </h2>
      <p className="mt-1.5 text-[14px] leading-relaxed text-[#64748B] max-w-sm mx-auto text-balance">
        Select your device below, and ensure it&apos;s connected to the internet or same network.
      </p>
    </header>
  );
}
