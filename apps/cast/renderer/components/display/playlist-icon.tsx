import type { ComponentType } from 'react';
import {
  Baby, Bird, BookOpen, CalendarBlank, Campfire, Church, Confetti, Cross, Fire, FilmSlate, Flag, Gift, GraduationCap,
  Guitar, HandsPraying, Headphones, Heart, Megaphone, MicrophoneStage, Moon, MusicNotes, PianoKeys, Plant, Sparkle,
  SpeakerHigh, Star, Sun, TreeEvergreen, Trophy, UsersThree, VideoCamera,
} from '@phosphor-icons/react';
import { List, cn } from '@lumacast/ui';

export interface PlaylistIconOption {
  /** The kebab-case Phosphor name stored with the playlist. */
  id: string;
  label: string;
  Icon: ComponentType<{ className?: string }>;
}

/** The icons an operator can give a playlist, in picker order. `list` is the default and is stored as no icon. */
export const PLAYLIST_ICONS: readonly PlaylistIconOption[] = [
  { id: 'list', label: 'List', Icon: List },
  { id: 'calendar-blank', label: 'Calendar', Icon: CalendarBlank },
  { id: 'sun', label: 'Sun', Icon: Sun },
  { id: 'moon', label: 'Moon', Icon: Moon },
  { id: 'star', label: 'Star', Icon: Star },
  { id: 'heart', label: 'Heart', Icon: Heart },
  { id: 'fire', label: 'Fire', Icon: Fire },
  { id: 'sparkle', label: 'Sparkle', Icon: Sparkle },
  { id: 'church', label: 'Church', Icon: Church },
  { id: 'cross', label: 'Cross', Icon: Cross },
  { id: 'book-open', label: 'Book', Icon: BookOpen },
  { id: 'hands-praying', label: 'Praying hands', Icon: HandsPraying },
  { id: 'bird', label: 'Bird', Icon: Bird },
  { id: 'plant', label: 'Plant', Icon: Plant },
  { id: 'tree-evergreen', label: 'Tree', Icon: TreeEvergreen },
  { id: 'campfire', label: 'Campfire', Icon: Campfire },
  { id: 'music-notes', label: 'Music', Icon: MusicNotes },
  { id: 'microphone-stage', label: 'Microphone', Icon: MicrophoneStage },
  { id: 'guitar', label: 'Guitar', Icon: Guitar },
  { id: 'piano-keys', label: 'Piano', Icon: PianoKeys },
  { id: 'headphones', label: 'Headphones', Icon: Headphones },
  { id: 'speaker-high', label: 'Speaker', Icon: SpeakerHigh },
  { id: 'video-camera', label: 'Video camera', Icon: VideoCamera },
  { id: 'film-slate', label: 'Film slate', Icon: FilmSlate },
  { id: 'users-three', label: 'People', Icon: UsersThree },
  { id: 'baby', label: 'Baby', Icon: Baby },
  { id: 'graduation-cap', label: 'Graduation cap', Icon: GraduationCap },
  { id: 'megaphone', label: 'Megaphone', Icon: Megaphone },
  { id: 'confetti', label: 'Confetti', Icon: Confetti },
  { id: 'gift', label: 'Gift', Icon: Gift },
  { id: 'trophy', label: 'Trophy', Icon: Trophy },
  { id: 'flag', label: 'Flag', Icon: Flag },
];

const ICONS_BY_ID = new Map(PLAYLIST_ICONS.map((option) => [option.id, option.Icon]));

interface PlaylistIconProps {
  /** The stored icon name; null, undefined or an unknown name draws the default list icon. */
  icon: string | null | undefined;
  className?: string;
}

/** A playlist's icon, falling back to the default list icon. */
export function PlaylistIcon({ icon, className }: PlaylistIconProps) {
  const Icon = (icon ? ICONS_BY_ID.get(icon) : undefined) ?? List;
  return <Icon className={cn('size-icon-md', className)} />;
}
