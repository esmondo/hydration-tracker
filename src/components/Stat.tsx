import React from 'react';

interface StatProps {
  label: string;
  value: string;
}

/**
 * Stat component for displaying a labeled value
 */
const Stat: React.FC<StatProps> = ({ label, value }) => {
  return (
    <div className="p-3 bg-neutral-50 border rounded-2xl">
      <div className="text-neutral-500">{label}</div>
      <div className="text-base font-semibold">{value}</div>
    </div>
  );
};

export default Stat;