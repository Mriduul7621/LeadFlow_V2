import React, { useEffect, useState } from 'react';
import { initialsOf, resolveAvatarUrl } from '../avatar';

/**
 * One avatar everywhere (Mahadi, 2026-12-06): shows the person's
 * unified profile photo (LH Storage `<employee_id>/avatar.jpg` via
 * resolveAvatarUrl) and falls back to initials when there is no
 * photo or the image fails to load. The wrapper keeps the caller's
 * existing avatar class (ep-avatar, ep-miniavatar, orgb-av, …) so
 * sizing/colour styling is unchanged.
 */
export function UserAvatar(props: {
  name: string;
  employeeId?: string | null;
  avatarUrl?: string | null;
  className?: string;
  imgClassName?: string;
  style?: React.CSSProperties;
}) {
  const src = resolveAvatarUrl({ avatarUrl: props.avatarUrl, employeeId: props.employeeId });
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    setFailed(false);
  }, [src]);

  return (
    <span className={props.className} style={props.style} aria-hidden="true">
      {src && !failed ? (
        <img
          src={src}
          alt=""
          className={props.imgClassName || 'w-full h-full object-cover rounded-full'}
          referrerPolicy="no-referrer"
          onError={() => setFailed(true)}
        />
      ) : (
        initialsOf(props.name)
      )}
    </span>
  );
}
