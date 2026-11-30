import { Check, Laptop, Pencil, RefreshCw, Smartphone, X } from 'lucide-react';
import { FormEvent, useState } from 'react';
import type { DeviceInfo, DevicePlatform } from '../types';

interface DeviceDiscoveryCardProps {
  myDeviceName: string;
  myPlatform: DevicePlatform;
  isConnected: boolean;
  isSearching: boolean;
  devices: DeviceInfo[];
  selectedDeviceId: string | null;
  onSelectDevice: (id: string) => void;
  onRenameDevice: (name: string) => void;
  onRefreshDevices: () => void;
}

function PlatformIcon({ platform, selected }: { platform: DevicePlatform; selected: boolean }) {
  const iconClass = selected ? 'text-[#754BF4]' : 'text-[#64748B]';
  if (platform === 'Desktop') {
    return <Laptop className={`w-5 h-5 ${iconClass}`} strokeWidth={1.9} />;
  }
  return <Smartphone className={`w-5 h-5 ${iconClass}`} strokeWidth={1.9} />;
}

export function DeviceDiscoveryCard({
  myDeviceName,
  myPlatform,
  isConnected,
  isSearching,
  devices,
  selectedDeviceId,
  onSelectDevice,
  onRenameDevice,
  onRefreshDevices,
}: DeviceDiscoveryCardProps) {
  const [editing, setEditing] = useState(false);
  const [draftName, setDraftName] = useState(myDeviceName);

  const handleEditOpen = () => {
    setDraftName(myDeviceName);
    setEditing(true);
  };

  const handleSave = (e: FormEvent) => {
    e.preventDefault();
    if (draftName.trim()) {
      onRenameDevice(draftName.trim());
    }
    setEditing(false);
  };

  return (
    <section
      aria-label="Available devices"
      className="flex-1 min-h-0 rounded-[26px] bg-[#EFE4FF] p-3 shadow-[0_14px_34px_rgba(124,83,244,0.12)] flex flex-col gap-2.5"
    >
      {/* Lavender gradient identity header */}
      <div className="shrink-0 rounded-[20px] bg-gradient-to-br from-[#A684FC] via-[#8E65F7] to-[#7448F2] p-3.5 sm:p-4 text-white flex items-center justify-between gap-3 shadow-[0_8px_20px_rgba(116,72,242,0.25)]">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-white/80">This Device</p>
          {editing ? (
            <form onSubmit={handleSave} className="mt-1.5 flex items-center gap-2">
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                maxLength={28}
                autoFocus
                aria-label="Device name"
                className="w-full max-w-[190px] px-2.5 py-1.5 text-[14px] font-semibold text-[#181D38] bg-white rounded-xl focus:outline-none focus:ring-2 focus:ring-white/60"
              />
              <button
                type="submit"
                aria-label="Save device name"
                className="min-h-[36px] px-3 rounded-xl bg-white text-[#7448F2] text-[13px] font-semibold hover:bg-white/90 transition-colors whitespace-nowrap shrink-0"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                aria-label="Cancel rename"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-xl bg-white/15 text-white hover:bg-white/25 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </form>
          ) : (
            <div className="mt-0.5 flex items-center gap-2 text-[16px] font-bold text-white">
              <span className="truncate">{myDeviceName}</span>
              <span className="text-[12px] font-medium text-white/80 shrink-0">
                · {myPlatform}
              </span>
            </div>
          )}
        </div>

        {!editing && (
          <button
            type="button"
            onClick={handleEditOpen}
            aria-label="Rename this device"
            className="min-h-[44px] min-w-[44px] px-3 flex items-center justify-center gap-1.5 rounded-2xl bg-white/20 hover:bg-white/30 text-[13px] font-semibold text-white transition-colors shrink-0 whitespace-nowrap"
          >
            <Pencil className="w-4 h-4" />
            <span>Rename</span>
          </button>
        )}
      </div>

      {/* Crisp white inner list surface */}
      <div className="flex-1 min-h-0 rounded-[20px] bg-white/95 p-3.5 sm:p-4 flex flex-col">
        <div className="shrink-0 flex items-center justify-between gap-2 mb-2.5">
          <div>
            <h3 className="text-[15px] font-bold text-[#181D38]">
              Available Device (<span className="font-mono-tabular">{devices.length}</span>)
            </h3>
            <p className="text-[12px] text-[#64748B]">
              {isSearching
                ? 'Searching for devices...'
                : isConnected
                ? 'Ready to connect'
                : 'Connecting to network...'}
            </p>
          </div>

          <button
            type="button"
            onClick={onRefreshDevices}
            aria-label="Search again for nearby devices"
            className="min-h-[40px] px-3 rounded-xl bg-[#F4EDFF] hover:bg-[#EAE0FF] text-[#7448F2] text-[13px] font-semibold flex items-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${isSearching ? 'animate-spin' : ''}`} />
            <span>Search Again</span>
          </button>
        </div>

        {devices.length === 0 ? (
          <div className="flex-1 min-h-0 py-4 px-3 flex flex-col items-center justify-center text-center">
            <div className="mx-auto w-11 h-11 rounded-2xl bg-[#F4EDFF] flex items-center justify-center text-[#7448F2] mb-2.5">
              <Smartphone className="w-5 h-5" />
            </div>
            <p className="text-[14px] font-semibold text-[#181D38]">
              {isSearching ? 'Searching for devices...' : 'No other devices found yet'}
            </p>
            <p className="mt-1 text-[13px] text-[#64748B] max-w-xs mx-auto leading-relaxed">
              Open this app or web link on your second device, then tap Search Again.
            </p>
          </div>
        ) : (
          <ul className="flex-1 min-h-0 overflow-y-auto divide-y divide-slate-100 pr-0.5" role="listbox" aria-label="Available devices">
            {devices.map((device) => {
              const isSelected = selectedDeviceId === device.id;
              return (
                <li key={device.id}>
                  <button
                    type="button"
                    role="option"
                    aria-selected={isSelected}
                    disabled={device.busy}
                    onClick={() => onSelectDevice(isSelected ? '' : device.id)}
                    className={`w-full min-h-[60px] py-3 px-3 -mx-1 rounded-2xl flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#7448F2] ${
                      device.busy
                        ? 'opacity-55 cursor-not-allowed'
                        : isSelected
                        ? 'bg-[#F4EDFF]'
                        : 'hover:bg-slate-50 active:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                          isSelected ? 'bg-[#E5D6FF]' : 'bg-[#F6F8FF]'
                        }`}
                      >
                        <PlatformIcon platform={device.platform} selected={isSelected} />
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-[15px] font-semibold truncate ${
                            isSelected ? 'text-[#7448F2]' : 'text-[#181D38]'
                          }`}
                        >
                          {device.name}
                        </p>
                        <p className="text-[12px] text-[#64748B] truncate">
                          {device.platform}
                          {device.busy ? ' · In active session' : ' · Ready'}
                        </p>
                      </div>
                    </div>

                    <div
                      className={`w-7 h-7 rounded-full flex items-center justify-center shrink-0 transition-all ${
                        isSelected
                          ? 'bg-[#7448F2] text-white scale-100'
                          : 'bg-transparent text-transparent scale-90'
                      }`}
                      aria-hidden="true"
                    >
                      <Check className="w-4 h-4" strokeWidth={2.75} />
                    </div>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>
    </section>
  );
}
