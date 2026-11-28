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
  const iconClass = selected ? 'text-[#3B82F6]' : 'text-slate-500';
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
      className="bg-white rounded-[20px] shadow-[0_4px_24px_rgba(15,23,42,0.05)] overflow-hidden"
    >
      {/* Current device identity row */}
      <div className="px-5 py-4 border-b border-slate-100 flex items-center justify-between gap-3">
        <div className="min-w-0 flex-1">
          <p className="text-[12px] font-medium text-[#64748B]">This Device</p>
          {editing ? (
            <form onSubmit={handleSave} className="mt-1 flex items-center gap-2">
              <input
                type="text"
                value={draftName}
                onChange={(e) => setDraftName(e.target.value)}
                maxLength={28}
                autoFocus
                aria-label="Device name"
                className="w-full max-w-[200px] px-2.5 py-1.5 text-[14px] font-semibold text-slate-900 bg-[#F5F7FA] rounded-lg border border-slate-200 focus:outline-none focus:ring-2 focus:ring-[#3B82F6]/30 focus:border-[#3B82F6]"
              />
              <button
                type="submit"
                aria-label="Save device name"
                className="min-h-[36px] px-3 rounded-lg bg-[#3B82F6] text-white text-[13px] font-semibold hover:bg-blue-600 transition-colors whitespace-nowrap shrink-0"
              >
                Save
              </button>
              <button
                type="button"
                onClick={() => setEditing(false)}
                aria-label="Cancel rename"
                className="min-h-[36px] min-w-[36px] flex items-center justify-center rounded-lg text-slate-500 hover:bg-slate-100 transition-colors"
              >
                <X className="w-4 h-4" />
              </button>
            </form>
          ) : (
            <div className="mt-0.5 flex items-center gap-2 text-[15px] font-semibold text-slate-900">
              <span className="truncate">{myDeviceName}</span>
              <span className="text-[12px] font-normal text-[#64748B] shrink-0">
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
            className="min-h-[44px] min-w-[44px] px-2.5 flex items-center justify-center gap-1.5 rounded-xl text-[13px] font-medium text-[#64748B] hover:text-slate-900 hover:bg-[#F5F7FA] transition-colors shrink-0"
          >
            <Pencil className="w-4 h-4" />
            <span>Rename</span>
          </button>
        )}
      </div>

      {/* Discovery list section */}
      <div className="p-5">
        <div className="flex items-center justify-between gap-2 mb-3">
          <div>
            <h3 className="text-[14px] font-semibold text-slate-800">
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
            className="min-h-[44px] px-3.5 rounded-xl bg-[#F5F7FA] hover:bg-blue-50 text-[#3B82F6] text-[13px] font-semibold flex items-center gap-1.5 active:scale-[0.98] transition-all whitespace-nowrap shrink-0"
          >
            <RefreshCw className={`w-4 h-4 ${isSearching ? 'animate-spin' : ''}`} />
            <span>Search Again</span>
          </button>
        </div>

        {devices.length === 0 ? (
          <div className="py-8 px-4 text-center">
            <div className="mx-auto w-11 h-11 rounded-2xl bg-[#F5F7FA] flex items-center justify-center text-slate-400 mb-3">
              <Smartphone className="w-5 h-5" />
            </div>
            <p className="text-[14px] font-medium text-slate-700">
              {isSearching ? 'Searching for devices...' : 'No other devices found yet'}
            </p>
            <p className="mt-1 text-[13px] text-[#64748B] max-w-xs mx-auto leading-relaxed">
              Open this same web link on your second mobile browser, then tap Search Again.
            </p>
          </div>
        ) : (
          <ul className="divide-y divide-slate-100" role="listbox" aria-label="Available devices">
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
                    className={`w-full min-h-[60px] py-3 px-3 -mx-1 rounded-xl flex items-center justify-between gap-3 text-left transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#3B82F6] ${
                      device.busy
                        ? 'opacity-55 cursor-not-allowed'
                        : isSelected
                        ? 'bg-blue-50/75'
                        : 'hover:bg-[#F5F7FA] active:bg-slate-100'
                    }`}
                  >
                    <div className="flex items-center gap-3.5 min-w-0">
                      <div
                        className={`w-10 h-10 rounded-xl flex items-center justify-center shrink-0 transition-colors ${
                          isSelected ? 'bg-blue-100/80' : 'bg-[#F5F7FA]'
                        }`}
                      >
                        <PlatformIcon platform={device.platform} selected={isSelected} />
                      </div>
                      <div className="min-w-0">
                        <p
                          className={`text-[15px] font-semibold truncate ${
                            isSelected ? 'text-[#3B82F6]' : 'text-slate-900'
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
                          ? 'bg-[#3B82F6] text-white scale-100'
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
