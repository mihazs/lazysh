import './Spinner.css';
/** A small ring that shows work in progress; the text beside it says what, so it is hidden from assistive technology. */
export default function Spinner() {
  return <span className="spinner" aria-hidden="true"/>;
}
